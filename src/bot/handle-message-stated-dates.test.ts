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
      updateExpense: async () => undefined,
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

const airbnb = {
  amount: 2000,
  currency: 'BRL',
  category: 'lodging',
  description: 'Airbnb Osaka',
  date: null,
} as const

describe('stated dates kept as written', () => {
  it('asks for dates when the model moved an end before the start into January', async () => {
    const s = setup({
      classification: {
        intent: 'ADD_EXPENSE',
        items: [{ ...airbnb, usageStart: '2026-12-28', usageEnd: '2027-01-22' }],
      },
    })

    await s.post(updateWith('Airbnb Osaka 2000 reais de 28/12 a 22/12', 42, askedAt))

    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(DATES_QUESTION)
  })

  it('saves the answered dates although the re-classified original still moves them', async () => {
    const original = 'Airbnb Osaka 2000 reais de 28/12 a 22/12'
    const s = setup({
      classification: {
        intent: 'ADD_EXPENSE',
        items: [{ ...airbnb, usageStart: '2025-12-28', usageEnd: '2026-01-22' }],
      },
      pending: {
        id: 1,
        userId: ana.id,
        type: 'dates',
        originalMessage: original,
        originalSentAt: new Date(askedAt * 1000),
        telegramBotMessageId: 900,
        expiresAt: new Date((askedAt + 600) * 1000),
        createdAt: new Date(askedAt * 1000),
      },
    })

    await s.post(updateWith('22/12 a 28/12', 43, askedAt + 60, 900))

    expect(s.inserted[0]?.[0]).toMatchObject({ usageStart: '2025-12-22', usageEnd: '2025-12-28' })
  })

  it('asks for dates when a lodging comes back as one day under a stated range', async () => {
    const s = setup({
      classification: {
        intent: 'ADD_EXPENSE',
        items: [{ ...airbnb, usageStart: '2026-12-20', usageEnd: null }],
      },
    })

    await s.post(updateWith('Airbnb 2000 reais de 20/12 a 25/12', 42, askedAt))

    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(DATES_QUESTION)
  })

  it('saves a round-trip flight over its stated range', async () => {
    const s = setup({
      classification: {
        intent: 'ADD_EXPENSE',
        items: [
          {
            ...airbnb,
            category: 'transport',
            description: 'voo',
            flight: true,
            usageStart: '2026-12-20',
            usageEnd: '2026-12-25',
          },
        ],
      },
    })

    await s.post(updateWith('voo 2000 reais de 20/12 a 25/12', 42, askedAt))

    expect(s.inserted[0]?.[0]).toMatchObject({ usageStart: '2026-12-20', usageEnd: '2026-12-25' })
  })

  it('saves a stay that crosses New Year', async () => {
    const s = setup({
      classification: {
        intent: 'ADD_EXPENSE',
        items: [{ ...airbnb, usageStart: '2026-12-28', usageEnd: '2027-01-05' }],
      },
    })

    await s.post(updateWith('Airbnb Osaka 2000 reais de 28/12 a 05/01', 42, askedAt))

    expect(s.inserted[0]?.[0]).toMatchObject({ usageStart: '2026-12-28', usageEnd: '2027-01-05' })
  })

  it('leaves named dates alone', async () => {
    const s = setup({
      classification: {
        intent: 'ADD_EXPENSE',
        items: [{ ...airbnb, usageStart: '2026-12-20', usageEnd: '2026-12-25' }],
      },
    })

    await s.post(updateWith('Airbnb Osaka 2000 reais de 20 a 25 de dezembro', 42, askedAt))

    expect(s.inserted[0]?.[0]).toMatchObject({ usageStart: '2026-12-20', usageEnd: '2026-12-25' })
  })

  it('asks for the dates after the currency answer when the model moved them', async () => {
    const original = 'Airbnb Osaka 2000 de 28/12 a 22/12'
    const s = setup({
      classification: {
        intent: 'ADD_EXPENSE',
        items: [{ ...airbnb, currency: 'BRL', usageStart: '2026-12-28', usageEnd: '2027-01-22' }],
      },
      pending: {
        id: 1,
        userId: ana.id,
        type: 'currency',
        originalMessage: original,
        originalSentAt: new Date(askedAt * 1000),
        telegramBotMessageId: 900,
        expiresAt: new Date((askedAt + 600) * 1000),
        createdAt: new Date(askedAt * 1000),
      },
    })

    await s.post(updateWith('reais', 43, askedAt + 60, 900))

    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(DATES_QUESTION)
    expect(s.createPendingRequest.mock.calls[0]?.[0]).toMatchObject({
      type: 'dates',
      originalMessage: `${original} (BRL)`,
    })
  })

  it('does not check dates of separate items as a range', async () => {
    const s = setup({
      classification: {
        intent: 'ADD_EXPENSE',
        items: [
          { ...airbnb, description: 'jantar', category: 'food', amount: 50 },
          {
            ...airbnb,
            description: 'passagem',
            category: 'transport',
            amount: 1000,
            usageStart: '2026-12-20',
            usageEnd: '2026-12-20',
          },
        ],
      },
    })

    await s.post(
      updateWith('ontem 09/12 jantar 50 reais e passagem para 20/12 1000 reais', 42, askedAt),
    )

    expect(s.inserted[0]).toHaveLength(2)
  })

  it('does not apply an edit whose period the model moved off the stated dates', async () => {
    const s = setup({
      classification: {
        intent: 'ADD_EXPENSE',
        items: [{ ...airbnb, usageStart: '2026-12-28', usageEnd: '2027-01-22' }],
      },
      existing: [
        {
          id: 3,
          itemIndex: 0,
          deletedAt: null,
          purchasedAt: new Date(askedAt * 1000),
        } as StoredExpense,
      ],
    })

    await s.post({
      update_id: 10,
      edited_message: updateWith('Airbnb Osaka 2000 reais de 28/12 a 22/12', 42, askedAt).message,
    })

    expect(s.sendMessage.mock.calls[0]?.[0].text).toMatch(/^Não consegui aplicar essa edição/)
  })
})
