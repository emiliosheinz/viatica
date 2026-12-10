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

function reply(text: string, replyTo = confirmationId, date = sentAt) {
  return {
    update_id: 9,
    message: {
      message_id: 42,
      date,
      chat: { id: -100123, type: 'supergroup' },
      from: { id: 555, is_bot: false },
      text,
      reply_to_message: { message_id: replyTo },
    },
  }
}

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
  linked = [
    expense(),
    expense({ id: 8, description: 'fruta', originalAmount: '5.00', baseAmount: '5.00' }),
  ],
  live = [] as StoredExpense[],
  classification = { intent: 'DELETE_EXPENSE', items: [] } as Classification,
  budgetNotes = async () => [] as string[],
  pending = [] as PendingRequest[],
}: {
  linked?: StoredExpense[]
  live?: StoredExpense[]
  classification?: Classification
  budgetNotes?: (rows: StoredExpense[]) => Promise<string[]>
  pending?: PendingRequest[]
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
      balanceLines: async () => ['Restam hoje: R$ 312,50', 'Restam no mês: R$ 9.000,00'],
      budgetNotes,
      findLiveExpensesByIds: async (ids: number[]) => live.filter((e) => ids.includes(e.id)),
      findExpensesByBotMessage: async (botMessageId) =>
        botMessageId === confirmationId ? linked : [],
      updateExpense: async (id, changes) => {
        updates.push({ id, changes })
        const row = linked.find((e) => e.id === id)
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

const questionId = 600
const bread = expense({ id: 7, description: 'pão', originalAmount: '7.00', baseAmount: '7.00' })
const fruit = expense({ id: 8, description: 'fruta', originalAmount: '5.00', baseAmount: '5.00' })
const chooseQuestion = (action: 'edit' | 'delete'): PendingRequest => ({
  id: 1,
  userId: 1,
  type: 'choose_expense',
  originalMessage: 'apaga o pão e a fruta',
  originalSentAt: new Date(sentAt * 1000),
  telegramBotMessageId: questionId,
  expiresAt: new Date(sentAt * 1000 + 10 * 60 * 1000),
  createdAt: new Date(sentAt * 1000),
  payload: {
    candidateIds: [7, 8],
    action,
    changes: action === 'edit' ? { amount: 9 } : null,
  },
})

describe('deleting several expenses from one choose question', () => {
  it.each(['1 e 2', '1, 2', '1 2', '1,2', ' 2 e 1 '])(
    'asks one confirmation for %j',
    async (text) => {
      const { post, sendMessage, created, softDeleted } = setup({
        live: [bread, fruit],
        pending: [chooseQuestion('delete')],
      })

      await post(reply(text, questionId))

      expect(softDeleted).toEqual([])
      expect(sendMessage.mock.calls[0]?.[0].text).toMatch(
        /^Apagar (pão|fruta) .* e (pão|fruta) .*\? Responda sim ou não\.$/,
      )
      expect(created).toEqual([
        expect.objectContaining({
          type: 'confirm_delete',
          payload: { expenseIds: expect.arrayContaining([7, 8]) },
        }),
      ])
    },
  )

  it('lists both in the question, then deletes both on sim', async () => {
    const { post, sendMessage, softDeleted } = setup({
      live: [bread, fruit],
      pending: [chooseQuestion('delete')],
    })
    await post(reply('1 e 2', questionId))
    expect(sendMessage.mock.calls[0]?.[0].text).toBe(
      'Apagar pão (R$ 7,00) e fruta (R$ 5,00)? Responda sim ou não.',
    )

    const confirm = setup({
      pending: [
        {
          ...chooseQuestion('delete'),
          type: 'confirm_delete',
          payload: { expenseIds: [7, 8] },
        },
      ],
      live: [bread, fruit],
    })
    await confirm.post(reply('sim', questionId))
    expect(confirm.softDeleted).toEqual([[7, 8]])
    expect(confirm.sendMessage.mock.calls[0]?.[0].text).toContain('pão')
    expect(confirm.sendMessage.mock.calls[0]?.[0].text).toContain('fruta')
    expect(softDeleted).toEqual([])
  })

  it('asks again when any number is out of range', async () => {
    const { post, sendMessage, created } = setup({
      live: [bread, fruit],
      pending: [chooseQuestion('delete')],
    })

    await post(reply('1 e 5', questionId))

    expect(created).toEqual([])
    expect(sendMessage.mock.calls[0]?.[0].text).toBe('Responda com um número de 1 a 2.')
  })

  it('does not take several numbers for an edit question', async () => {
    const { post, created, updates } = setup({
      live: [bread, fruit],
      pending: [chooseQuestion('edit')],
      classification: { intent: 'NONE', items: [] },
    })

    await post(reply('1 e 2', questionId))

    expect(created).toEqual([])
    expect(updates).toEqual([])
  })

  it('words the question by action', async () => {
    const del = setup({ linked: [bread, fruit] })
    await del.post(reply('apaga isso'))
    expect(del.sendMessage.mock.calls[0]?.[0].text).toBe(
      'Qual gasto?\n1. pão (R$ 7,00) em 09/12\n2. fruta (R$ 5,00) em 09/12\nResponda com o número (ou vários, ex.: 1 e 2).',
    )
  })
})
