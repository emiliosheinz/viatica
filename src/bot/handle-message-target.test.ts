import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import type { ExpenseChanges, NewExpense, StoredExpense } from '../db/expenses.ts'
import type { NewPendingRequest, PendingRequest } from '../db/pending-requests.ts'
import type { Classification } from '../llm/classify.ts'
import { createHandleMessage } from './handle-message.ts'

const ana = { id: 1, name: 'Ana' }
const confirmationId = 500
// 2026-12-09T12:00:00Z, a Wednesday afternoon in São Paulo.
const sentAt = 1_796_817_600
const now = new Date(sentAt * 1000 + 2000)

function expense(overrides: Partial<StoredExpense> = {}): StoredExpense {
  return {
    id: 7,
    userId: 1,
    originalAmount: '15.00',
    originalCurrency: 'BRL',
    baseAmount: '15.00',
    exchangeRate: '1',
    conversionStatus: 'converted',
    category: 'food',
    description: 'almoço',
    purchasedAt: new Date('2026-12-09T11:00:00Z'),
    usageStart: '2026-12-09',
    usageEnd: '2026-12-09',
    telegramUserMessageId: 41,
    telegramBotMessageId: confirmationId,
    itemIndex: 0,
    deletedAt: null,
    createdAt: new Date('2026-12-09T11:00:00Z'),
    updatedAt: new Date('2026-12-09T11:00:00Z'),
    ...overrides,
  }
}

function setup({
  linked = [expense()],
  classification = { intent: 'DELETE_EXPENSE', items: [] } as Classification,
  budgetNotes = async () => [] as string[],
  pending = [] as PendingRequest[],
  recent = [] as StoredExpense[],
}: {
  linked?: StoredExpense[]
  classification?: Classification
  budgetNotes?: (rows: StoredExpense[]) => Promise<string[]>
  pending?: PendingRequest[]
  recent?: StoredExpense[]
} = {}) {
  const created: NewPendingRequest[] = []
  const closed: { telegramBotMessageId: number; userId: number }[] = []
  const softDeleted: number[][] = []
  const updates: { id: number; changes: ExpenseChanges }[] = []
  const inserted: NewExpense[][] = []
  const relinked: { ids: number[]; botMessageId: number }[] = []
  const classify = vi.fn(async (_input: unknown) => classification)
  const convert = vi.fn(async (amount: number, currency: string) =>
    currency === 'BRL'
      ? { status: 'converted' as const, baseAmount: amount, rate: 1 }
      : { status: 'converted' as const, baseAmount: amount * 6, rate: 6 },
  )
  const sendMessage = vi.fn(
    async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
      messageId: 777,
    }),
  )
  const app = createApp({
    pingDb: async () => {},
    webhookSecret: 's',
    findUser: async () => ana,
    claimUpdate: async () => true,
    releaseUpdate: async () => {},
    handleMessage: createHandleMessage({
      now: () => now,
      classify,
      getTimezone: async () => 'America/Sao_Paulo',
      setTimezone: async (name) => name,
      setBudget: async (input) => ({
        monthlyAmount: input.amount,
        effectiveFrom: input.effectiveFrom,
      }),
      convert,
      insertExpenses: async (rows) => {
        inserted.push(rows)
      },
      findExpensesByMessage: async () => [],
      setBotMessageId: async (ids, botMessageId) => {
        relinked.push({ ids, botMessageId })
      },
      sendMessage,
      createPendingRequest: async (row) => {
        created.push(row)
      },
      findPendingRequest: async (query) =>
        pending.find(
          (p) =>
            p.telegramBotMessageId === query.telegramBotMessageId &&
            p.userId === query.userId &&
            p.type === query.type &&
            query.at < p.expiresAt,
        ),
      deletePendingRequest: async (query) => {
        closed.push(query)
      },
      softDeleteExpenses: async (ids) => {
        softDeleted.push(ids)
      },
      findLatestExpenses: async () => recent,
      findLiveExpensesByIds: async (ids) => recent.filter((row) => ids.includes(row.id)),
      balanceLines: async () => ['Restam hoje: R$ 312,50', 'Restam no mês: R$ 9.000,00'],
      budgetNotes,
      findExpensesByBotMessage: async (botMessageId) =>
        botMessageId === confirmationId ? linked : [],
      updateExpense: async (id, changes) => {
        updates.push({ id, changes })
        const row = [...linked, ...recent].find((e) => e.id === id)
        return row && { ...row, ...changes, updatedAt: now }
      },
    }),
  })
  const post = (body: unknown) =>
    app.request('/telegram/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 's' },
      body: JSON.stringify(body),
    })
  return { post, sendMessage, classify, updates, created, closed, softDeleted }
}

function message(
  text: string,
  { replyTo, date = sentAt }: { replyTo?: number; date?: number } = {},
) {
  return {
    update_id: 9,
    message: {
      message_id: 42,
      date,
      chat: { id: -100123, type: 'supergroup' },
      from: { id: 555, is_bot: false },
      text,
      ...(replyTo !== undefined && { reply_to_message: { message_id: replyTo } }),
    },
  }
}

const lunch = expense({ id: 11, telegramBotMessageId: 501 })
const uber1 = expense({
  id: 12,
  description: 'uber',
  category: 'transport',
  telegramBotMessageId: 502,
})
const uber2 = expense({
  id: 13,
  description: 'uber',
  category: 'transport',
  originalAmount: '22.00',
  baseAmount: '22.00',
  usageStart: '2026-12-08',
  usageEnd: '2026-12-08',
  telegramBotMessageId: 503,
})
const edit = (changes: NonNullable<Classification['changes']>, target: Classification['target']) =>
  ({ intent: 'EDIT_EXPENSE', items: [], changes, target }) as Classification

const choiceId = 700
const choice = (payload: unknown, overrides: Partial<PendingRequest> = {}): PendingRequest => ({
  id: 2,
  userId: 1,
  type: 'choose_expense',
  originalMessage: 'uber foi 30',
  originalSentAt: new Date(sentAt * 1000),
  telegramBotMessageId: choiceId,
  expiresAt: new Date(sentAt * 1000 + 10 * 60 * 1000),
  createdAt: new Date(sentAt * 1000),
  payload,
  ...overrides,
})

describe('picking the expense an edit or delete targets', () => {
  it("sends the author's recent expenses to the classifier", async () => {
    const { post, classify } = setup({
      recent: [lunch],
      classification: edit({ amount: 40 }, { expenseId: 11, candidateIds: [] }),
    })

    await post(message('o almoço foi 40'))

    expect(classify).toHaveBeenCalledWith(
      expect.objectContaining({
        recentExpenses: [
          { id: 11, date: '2026-12-09', description: 'almoço', amount: '15.00', currency: 'BRL' },
        ],
      }),
    )
  })

  it('edits the one expense the model picks without asking', async () => {
    const { post, updates, sendMessage } = setup({
      recent: [uber1, lunch],
      classification: edit({ amount: 40 }, { expenseId: 11, candidateIds: [] }),
    })

    await post(message('o almoço foi 40'))

    expect(updates).toEqual([
      { id: 11, changes: expect.objectContaining({ originalAmount: '40.00' }) },
    ])
    expect(sendMessage.mock.calls[0]?.[0].text).toMatch(
      /^Atualizado: R\$ 40,00 · alimentação · almoço \(antes: R\$ 15,00\)/,
    )
  })

  it('asks about the picked expense when the text has no correction cue', async () => {
    const { post, updates, created, sendMessage } = setup({
      recent: [lunch],
      classification: edit({ amount: 40 }, { expenseId: 11, candidateIds: [] }),
    })

    await post(message('o almoço custou 40'))

    expect(updates).toEqual([])
    expect(sendMessage.mock.calls[0]?.[0].text).toMatch(/^Qual gasto\?\n1\. almoço/)
    expect(created).toEqual([
      expect.objectContaining({
        type: 'choose_expense',
        payload: expect.objectContaining({ candidateIds: [11], action: 'edit' }),
      }),
    ])
  })

  it.each(['Corrija o almoço para 40', 'NA VERDADE o almoço é 40', 'o almoço estava errado, 40'])(
    'edits directly when the text has a correction cue: %s',
    async (text) => {
      const { post, updates } = setup({
        recent: [lunch],
        classification: edit({ amount: 40 }, { expenseId: 11, candidateIds: [] }),
      })

      await post(message(text))

      expect(updates).toHaveLength(1)
    },
  )

  it('lists the candidates when several fit, and applies the edit to the numbered one', async () => {
    const first = setup({
      recent: [uber2, uber1, lunch],
      classification: edit({ amount: 30 }, { expenseId: null, candidateIds: [13, 12] }),
    })

    await first.post(message('o uber foi 30'))

    expect(first.updates).toEqual([])
    expect(first.sendMessage.mock.calls[0]?.[0].text).toBe(
      'Qual gasto?\n1. uber (R$ 22,00) em 08/12\n2. uber (R$ 15,00) em 09/12\nResponda com o número.',
    )
    const [request] = first.created
    expect(request).toMatchObject({
      type: 'choose_expense',
      payload: { candidateIds: [13, 12], action: 'edit', changes: { amount: 30 } },
    })

    const second = setup({ recent: [uber2, uber1, lunch], pending: [choice(request?.payload)] })
    await second.post(message('2', { replyTo: choiceId }))

    expect(second.updates).toEqual([
      { id: 12, changes: expect.objectContaining({ originalAmount: '30.00' }) },
    ])
    expect(second.closed).toEqual([{ telegramBotMessageId: choiceId, userId: 1 }])
  })

  it('asks to confirm a delete of the one expense the model picks', async () => {
    const { post, sendMessage, created, softDeleted } = setup({
      recent: [lunch],
      classification: {
        intent: 'DELETE_EXPENSE',
        items: [],
        target: { expenseId: 11, candidateIds: [] },
      },
    })

    await post(message('apaga o café'))

    expect(softDeleted).toEqual([])
    expect(sendMessage.mock.calls[0]?.[0].text).toBe(
      'Apagar almoço (R$ 15,00)? Responda sim ou não.',
    )
    expect(created).toEqual([
      expect.objectContaining({ type: 'confirm_delete', payload: { expenseIds: [11] } }),
    ])
  })

  it('never applies an id outside the list', async () => {
    const { post, updates, created, sendMessage } = setup({
      recent: [uber1, lunch],
      classification: edit({ amount: 40 }, { expenseId: 999, candidateIds: [] }),
    })

    await post(message('o almoço foi 40'))

    expect(updates).toEqual([])
    expect(created).toEqual([])
    expect(sendMessage.mock.calls[0]?.[0].text).toBe(
      'Não encontrei esse gasto entre os seus últimos.',
    )
  })

  it('asks about a single candidate the model only guessed', async () => {
    const { post, updates, created } = setup({
      recent: [uber1, lunch],
      classification: edit({ amount: 40 }, { expenseId: null, candidateIds: [11, 999] }),
    })

    await post(message('o jantar foi 40'))

    expect(updates).toEqual([])
    expect(created).toEqual([
      expect.objectContaining({
        type: 'choose_expense',
        payload: expect.objectContaining({ candidateIds: [11] }),
      }),
    ])
  })

  it('ignores a choice after 10 minutes', async () => {
    const { post, updates } = setup({
      recent: [uber2, uber1],
      pending: [choice({ candidateIds: [13, 12], action: 'edit', changes: { amount: 30 } })],
      classification: { intent: 'NONE', items: [] },
    })

    await post(message('2', { replyTo: choiceId, date: sentAt + 11 * 60 }))

    expect(updates).toEqual([])
  })

  it('says so when the author has no expenses to change', async () => {
    const { post, sendMessage } = setup({
      classification: edit({ amount: 40 }, { expenseId: null, candidateIds: [] }),
    })

    await post(message('o almoço foi 40'))

    expect(sendMessage.mock.calls[0]?.[0].text).toBe(
      'Não encontrei esse gasto entre os seus últimos.',
    )
  })

  it('subtracts a refund from the expense chosen by number', async () => {
    const { post, updates } = setup({
      recent: [uber2, uber1],
      pending: [choice({ candidateIds: [13, 12], action: 'edit', changes: { refundAmount: 5 } })],
    })

    await post(message('1', { replyTo: choiceId }))

    expect(updates).toEqual([
      { id: 13, changes: expect.objectContaining({ originalAmount: '17.00' }) },
    ])
  })

  it('subtracts a refund from the expense the model picks', async () => {
    const { post, updates } = setup({
      recent: [lunch],
      classification: edit({ refundAmount: 5 }, { expenseId: 11, candidateIds: [] }),
    })

    await post(message('na verdade recebi 5 de volta do almoço'))

    expect(updates).toEqual([
      { id: 11, changes: expect.objectContaining({ originalAmount: '10.00' }) },
    ])
  })
})
