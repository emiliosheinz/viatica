import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import type { DailyBalance } from '../budget/daily-limit.ts'
import type { NewExpense, StoredExpense } from '../db/expenses.ts'
import type { PendingRequest } from '../db/pending-requests.ts'
import type { Classification } from '../llm/classify.ts'
import { createHandleMessage } from './handle-message.ts'

const ana = { id: 1, name: 'Ana' }
const getDailyBalance = async (): Promise<DailyBalance | null> => ({
  dailyLimit: 50_000,
  spentToday: 18_750,
  leftToday: 31_250,
})
const balanceText = 'Restam hoje: R$ 312,50'

function updateWith(
  text: string,
  {
    messageId = 42,
    date = 1_765_000_000,
    replyTo,
  }: { messageId?: number; date?: number; replyTo?: number } = {},
) {
  return {
    update_id: 9,
    message: {
      message_id: messageId,
      date,
      chat: { id: -100123, type: 'supergroup' },
      from: { id: 555, is_bot: false },
      text,
      ...(replyTo !== undefined && { reply_to_message: { message_id: replyTo } }),
    },
  }
}

function storedRow(id: number): StoredExpense {
  return {
    id,
    userId: 1,
    originalAmount: '25.00',
    originalCurrency: 'EUR',
    baseAmount: '156.25',
    exchangeRate: '6.25',
    conversionStatus: 'converted',
    category: 'food',
    description: 'lunch',
    purchasedAt: new Date(),
    usageStart: '2026-12-09',
    usageEnd: '2026-12-09',
    telegramUserMessageId: 42,
    telegramBotMessageId: null,
    itemIndex: id - 1,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as StoredExpense
}

function setup({
  existing = [] as StoredExpense[],
  classification = { intent: 'NONE', items: [] } as Classification,
  pending,
}: {
  existing?: StoredExpense[]
  classification?: Classification
  pending?: PendingRequest
} = {}) {
  const inserted: NewExpense[][] = []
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
      classify: async () => classification,
      getTimezone: async () => 'Asia/Tokyo',
      setTimezone: async (name) => name,
      setBudget: async (input) => ({
        monthlyAmount: input.amount,
        effectiveFrom: input.effectiveFrom,
      }),
      convert: async (amount) => ({ status: 'converted', baseAmount: amount * 6.25, rate: 6.25 }),
      insertExpenses: async (rows) => {
        inserted.push(rows)
      },
      findExpensesByMessage: async () =>
        existing.length > 0
          ? existing
          : (inserted[0] ?? []).map((row, i) => ({ ...storedRow(i + 1), ...row }) as StoredExpense),
      setBotMessageId: async () => {},
      sendMessage,
      createPendingRequest: async () => {},
      findPendingRequest: async (query) =>
        pending &&
        pending.telegramBotMessageId === query.telegramBotMessageId &&
        pending.userId === query.userId &&
        pending.type === query.type &&
        query.at < pending.expiresAt
          ? pending
          : undefined,
      deletePendingRequest: async () => {},
      getDailyBalance,
    }),
  })
  const post = (body: unknown) =>
    app.request('/telegram/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 's' },
      body: JSON.stringify(body),
    })
  return { post, sendMessage }
}

describe('balance line in replies', () => {
  it('ends the confirmation of a stored expense with the balance line', async () => {
    const s = setup()

    await s.post(updateWith('25 eur lunch'))

    const lines = s.sendMessage.mock.calls[0]?.[0].text.split('\n')
    expect(lines).toHaveLength(2)
    expect(lines?.[0]).toMatch(/^Registrado:/)
    expect(lines?.[1]).toBe(balanceText)
  })

  it('ends the re-confirmation of stored rows with one balance line', async () => {
    const s = setup({ existing: [storedRow(1), storedRow(2)] })

    await s.post(updateWith('25 eur lunch'))

    const lines = s.sendMessage.mock.calls[0]?.[0].text.split('\n')
    expect(lines).toHaveLength(3)
    expect(lines?.at(-1)).toBe(balanceText)
  })

  it('ends the confirmation of an expense completed by a currency answer with the balance line', async () => {
    const askedAt = 1_765_000_000
    const question: PendingRequest = {
      id: 3,
      userId: ana.id,
      type: 'currency',
      originalMessage: 'lunch 30',
      originalSentAt: new Date(askedAt * 1000),
      telegramBotMessageId: 777,
      expiresAt: new Date((askedAt + 600) * 1000),
      createdAt: new Date(askedAt * 1000),
    }
    const s = setup({
      pending: question,
      classification: {
        intent: 'ADD_EXPENSE',
        items: [{ amount: 30, currency: null, category: 'food', description: 'lunch', date: null }],
      },
    })

    await s.post(updateWith('euros', { messageId: 50, date: askedAt + 120, replyTo: 777 }))

    const lines = s.sendMessage.mock.calls[0]?.[0].text.split('\n')
    expect(lines).toHaveLength(2)
    expect(lines?.[1]).toBe(balanceText)
  })
})
