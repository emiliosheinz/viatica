import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import type { NewExpense, StoredExpense } from '../db/expenses.ts'
import type { NewPendingRequest, PendingRequest } from '../db/pending-requests.ts'
import { DATES_QUESTION } from '../expenses/replies.ts'
import type { Classification } from '../llm/classify.ts'
import { createHandleMessage } from './handle-message.ts'

const ana = { id: 1, name: 'Ana' }
const askedAt = 1_765_000_000 // 2025-12-06T05:46:40Z, 2025-12-06 in Lisbon
const timezone = 'Europe/Lisbon'

function updateWith(text: string, messageId: number, date: number, replyTo?: number) {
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

function setup({
  classification,
  pending,
  existing = [],
  now = new Date(askedAt * 1000),
}: {
  classification: Classification
  pending?: PendingRequest
  existing?: StoredExpense[]
  now?: Date
}) {
  const inserted: NewExpense[][] = []
  const classify = vi.fn(
    async (_input: { text: string; now: Date; timezone: string }) => classification,
  )
  const insertExpenses = vi.fn(async (rows: NewExpense[]) => {
    inserted.push(rows)
  })
  const sendMessage = vi.fn(
    async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
      messageId: 777,
    }),
  )
  const createPendingRequest = vi.fn(async (_row: NewPendingRequest) => {})
  const findPendingRequest = vi.fn(
    async (
      query: Pick<PendingRequest, 'telegramBotMessageId' | 'userId' | 'type'> & { at: Date },
    ) =>
      pending &&
      pending.telegramBotMessageId === query.telegramBotMessageId &&
      pending.userId === query.userId &&
      pending.type === query.type &&
      query.at < pending.expiresAt
        ? pending
        : undefined,
  )
  const deletePendingRequest = vi.fn(
    async (_query: Pick<PendingRequest, 'telegramBotMessageId' | 'userId'>) => {},
  )
  const app = createApp({
    pingDb: async () => {},
    webhookSecret: 's',
    findUser: async () => ana,
    claimUpdate: async () => true,
    releaseUpdate: async () => {},
    handleMessage: createHandleMessage({
      classify,
      getTimezone: async () => timezone,
      setTimezone: async (name) => name,
      setBudget: async (input) => ({
        monthlyAmount: input.amount,
        effectiveFrom: input.effectiveFrom,
      }),
      convert: async (amount) => ({ status: 'converted', baseAmount: amount, rate: 1 }),
      insertExpenses,
      findExpensesByMessage: async () =>
        existing.length > 0
          ? existing
          : (inserted[0] ?? []).map(
              (row, i) => ({ ...row, id: i + 1, telegramBotMessageId: null }) as StoredExpense,
            ),
      setBotMessageId: async () => {},
      sendMessage,
      createPendingRequest,
      findPendingRequest,
      deletePendingRequest,
      now: () => now,
    }),
  })
  const post = (body: unknown) =>
    app.request('/telegram/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 's' },
      body: JSON.stringify(body),
    })
  return {
    post,
    inserted,
    classify,
    insertExpenses,
    sendMessage,
    createPendingRequest,
    deletePendingRequest,
  }
}

const hotel = {
  amount: 300,
  currency: 'EUR',
  category: 'lodging',
  description: 'hotel em Kyoto',
  date: null,
  perNight: true,
} as const

describe('a nightly price', () => {
  it.each([
    ['EUR', 300, '1500.00'],
    ['BRL', 250.5, '1252.50'],
  ])('stores the %s price times the 5 nights from 20 to 25', async (currency, amount, total) => {
    const s = setup({
      classification: {
        intent: 'ADD_EXPENSE',
        items: [{ ...hotel, currency, amount, usageStart: '2026-12-20', usageEnd: '2026-12-25' }],
      },
    })

    await s.post(updateWith('hotel em Kyoto 300 por noite de 20 a 25 de dezembro', 42, askedAt))

    expect(s.inserted[0]?.[0]).toMatchObject({
      originalAmount: total,
      originalCurrency: currency,
      baseAmount: total,
      description: 'hotel em Kyoto',
    })
  })

  it('counts a same-day period as one night', async () => {
    const s = setup({
      classification: {
        intent: 'ADD_EXPENSE',
        items: [{ ...hotel, usageStart: '2026-12-20', usageEnd: '2026-12-20' }],
      },
    })

    await s.post(updateWith('hotel em Kyoto 300 por noite dia 20', 42, askedAt))

    expect(s.inserted[0]?.[0]).toMatchObject({ originalAmount: '300.00' })
  })

  it('asks for the dates when it has none, then saves the total from the answer', async () => {
    const asked = setup({ classification: { intent: 'ADD_EXPENSE', items: [hotel] } })

    await asked.post(updateWith('hotel em Kyoto 300 euros por noite', 42, askedAt))

    expect(asked.insertExpenses).not.toHaveBeenCalled()
    expect(asked.sendMessage.mock.calls[0]?.[0].text).toBe(DATES_QUESTION)

    const question: PendingRequest = {
      id: 3,
      userId: ana.id,
      type: 'dates',
      originalMessage: 'hotel em Kyoto 300 euros por noite',
      originalSentAt: new Date(askedAt * 1000),
      telegramBotMessageId: 777,
      expiresAt: new Date((askedAt + 600) * 1000),
      createdAt: new Date(askedAt * 1000),
    }
    const answered = setup({
      pending: question,
      classification: { intent: 'ADD_EXPENSE', items: [hotel] },
    })

    await answered.post(updateWith('20/12 a 25/12', 50, askedAt + 120, 777))

    expect(answered.inserted[0]?.[0]).toMatchObject({
      originalAmount: '1500.00',
      usageStart: '2025-12-20',
      usageEnd: '2025-12-25',
    })
  })
})
