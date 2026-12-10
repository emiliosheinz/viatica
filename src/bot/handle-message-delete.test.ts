import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import type { DailyBalance } from '../budget/daily-limit.ts'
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
  linked = [expense()],
  classification = { intent: 'DELETE_EXPENSE', items: [] } as Classification,
  budgetNotes = async () => [] as string[],
  pending = [] as PendingRequest[],
}: {
  linked?: StoredExpense[]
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
      getDailyBalance: async (): Promise<DailyBalance | null> => ({
        dailyLimit: 50_000,
        spentToday: 18_750,
        leftToday: 31_250,
      }),
      budgetNotes,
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
const question = (overrides: Partial<PendingRequest> = {}): PendingRequest => ({
  id: 1,
  userId: 1,
  type: 'confirm_delete',
  originalMessage: 'apaga isso',
  originalSentAt: new Date(sentAt * 1000),
  telegramBotMessageId: questionId,
  expiresAt: new Date(sentAt * 1000 + 10 * 60 * 1000),
  createdAt: new Date(sentAt * 1000),
  payload: { expenseIds: [7] },
  ...overrides,
})

describe('deleting an expense by replying to its confirmation', () => {
  it('asks to confirm and deletes nothing yet', async () => {
    const { post, sendMessage, created, softDeleted } = setup()

    await post(reply('apaga isso'))

    expect(softDeleted).toEqual([])
    expect(sendMessage).toHaveBeenCalledWith({
      chatId: -100123,
      text: 'Apagar almoço (R$ 15,00)? Responda sim ou não.',
      replyToMessageId: 42,
    })
    expect(created).toEqual([
      expect.objectContaining({
        userId: 1,
        type: 'confirm_delete',
        telegramBotMessageId: 777,
        payload: { expenseIds: [7] },
        expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
      }),
    ])
  })

  it('shows a foreign expense in its own currency', async () => {
    const { post, sendMessage } = setup({
      linked: [expense({ originalAmount: '25.00', originalCurrency: 'EUR' })],
    })

    await post(reply('foi reembolsado'))

    expect(sendMessage.mock.calls[0]?.[0].text).toBe(
      'Apagar almoço (25,00 EUR)? Responda sim ou não.',
    )
  })

  it("soft-deletes on 'sim' and replies with the balance", async () => {
    const { post, sendMessage, softDeleted, closed } = setup({ pending: [question()] })

    await post(reply('Sim', questionId))

    expect(softDeleted).toEqual([[7]])
    expect(sendMessage).toHaveBeenCalledWith({
      chatId: -100123,
      text: 'Gasto apagado.\nRestam hoje: R$ 312,50',
      replyToMessageId: 42,
    })
    expect(closed).toEqual([{ telegramBotMessageId: questionId, userId: 1 }])
  })

  it("keeps the expense on 'não' and closes the question", async () => {
    const { post, sendMessage, softDeleted, closed } = setup({ pending: [question()] })

    await post(reply('não', questionId))

    expect(softDeleted).toEqual([])
    expect(sendMessage.mock.calls[0]?.[0].text).toBe('Ok, o gasto foi mantido.')
    expect(closed).toEqual([{ telegramBotMessageId: questionId, userId: 1 }])
  })

  it('asks again on any other answer, keeping the expenses to delete', async () => {
    const { post, sendMessage, softDeleted, created, closed } = setup({ pending: [question()] })

    await post(reply('talvez', questionId))

    expect(softDeleted).toEqual([])
    expect(sendMessage.mock.calls[0]?.[0].text).toBe('Responda sim ou não.')
    expect(created).toEqual([
      expect.objectContaining({ type: 'confirm_delete', payload: { expenseIds: [7] } }),
    ])
    expect(closed).toEqual([{ telegramBotMessageId: questionId, userId: 1 }])
  })

  it("ignores a 'sim' after the question expired", async () => {
    const late = sentAt + 11 * 60
    const { post, softDeleted } = setup({
      pending: [question()],
      classification: { intent: 'NONE', items: [] },
    })

    await post(reply('sim', questionId, late))

    expect(softDeleted).toEqual([])
  })

  it('refuses an expense of a closed month before asking', async () => {
    const { post, sendMessage, created } = setup({
      linked: [expense({ usageStart: '2026-11-30', usageEnd: '2026-11-30' })],
    })

    await post(reply('apaga isso'))

    expect(created).toEqual([])
    expect(sendMessage.mock.calls[0]?.[0].text).toBe(
      'Esse gasto é de um mês já fechado e não pode ser alterado.',
    )
  })

  it('asks which one when the confirmation lists several expenses', async () => {
    const { post, sendMessage, created } = setup({
      linked: [expense(), expense({ id: 8, itemIndex: 1 })],
    })

    await post(reply('apaga isso'))

    expect(created).toEqual([
      expect.objectContaining({
        type: 'choose_expense',
        payload: expect.objectContaining({ candidateIds: [7, 8] }),
      }),
    ])
    expect(sendMessage.mock.calls[0]?.[0].text).toBe(
      'Qual gasto?\n1. almoço (R$ 15,00) em 09/12\n2. almoço (R$ 15,00) em 09/12\nResponda com o número.',
    )
  })
})
