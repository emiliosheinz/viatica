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

const stay = {
  amount: 3000,
  currency: 'BRL',
  category: 'lodging',
  description: 'Airbnb',
  date: null,
  periodVague: true,
} as const
const taxi = {
  amount: 40,
  currency: 'BRL',
  category: 'transport',
  description: 'taxi',
  date: null,
  usageStart: '2025-12-01',
  usageEnd: '2025-12-02',
} as const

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

describe('asking for the dates of a vague period', () => {
  it('saves nothing, asks for the dates and opens a dates request', async () => {
    const s = setup({
      now: new Date((askedAt + 30) * 1000),
      classification: { intent: 'ADD_EXPENSE', items: [stay] },
    })

    const response = await s.post(updateWith('Airbnb abril 3000 reais', 42, askedAt))

    expect(response.status).toBe(200)
    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.sendMessage).toHaveBeenCalledTimes(1)
    expect(s.sendMessage).toHaveBeenCalledWith({
      chatId: -100123,
      text: 'Quais datas? Ex.: 20/04 a 20/05',
      replyToMessageId: 42,
    })
    expect(s.createPendingRequest).toHaveBeenCalledWith({
      userId: ana.id,
      type: 'dates',
      originalMessage: 'Airbnb abril 3000 reais',
      telegramBotMessageId: 777,
      originalSentAt: new Date(askedAt * 1000),
      expiresAt: new Date((askedAt + 30 + 600) * 1000),
    })
  })

  it('asks for the currency first when the message also lacks one', async () => {
    const s = setup({
      classification: { intent: 'ADD_EXPENSE', items: [{ ...stay, currency: null }] },
    })

    await s.post(updateWith('Airbnb abril 3000', 42, askedAt))

    expect(s.sendMessage.mock.calls[0]?.[0].text).not.toBe(DATES_QUESTION)
    expect(s.createPendingRequest.mock.calls[0]?.[0].type).toBe('currency')
  })
})

describe('answering the dates question', () => {
  const reply = 50
  const question: PendingRequest = {
    id: 3,
    userId: ana.id,
    type: 'dates',
    originalMessage: 'Airbnb abril 3000 reais e taxi 40',
    originalSentAt: new Date(askedAt * 1000),
    telegramBotMessageId: 777,
    expiresAt: new Date((askedAt + 600) * 1000),
    createdAt: new Date(askedAt * 1000),
  }
  const original: Classification = { intent: 'ADD_EXPENSE', items: [stay, taxi] }
  const answer = (text: string, date = askedAt + 120, replyTo = 777) =>
    updateWith(text, reply, date, replyTo)

  it('gives every vague item the dates, keeps the others, and closes the question', async () => {
    const s = setup({ pending: question, classification: original })

    const response = await s.post(answer('20/04 a 30/04'))

    expect(response.status).toBe(200)
    expect(s.classify.mock.calls[0]?.[0].now).toEqual(new Date(askedAt * 1000))
    const rows = s.inserted[0] ?? []
    expect(rows.map((row) => [row.description, row.usageStart, row.usageEnd])).toEqual([
      ['Airbnb', '2026-04-20', '2026-04-30'],
      ['taxi', '2025-12-01', '2025-12-02'],
    ])
    expect(rows.every((row) => row.telegramUserMessageId === reply)).toBe(true)
    expect(rows.every((row) => row.purchasedAt.getTime() === askedAt * 1000)).toBe(true)
    expect(s.deletePendingRequest).toHaveBeenCalledWith({
      telegramBotMessageId: 777,
      userId: ana.id,
    })
    expect(s.sendMessage).toHaveBeenCalledTimes(1)
    expect(s.sendMessage.mock.calls[0]?.[0]).toMatchObject({ replyToMessageId: reply })
    expect(s.sendMessage.mock.calls[0]?.[0].text).toContain('Registrado: R$ 3.000,00')
  })

  it('reads a single date as a one-day period', async () => {
    const s = setup({ pending: question, classification: original })

    await s.post(answer('20/04'))

    expect(s.inserted[0]?.[0]).toMatchObject({ usageStart: '2026-04-20', usageEnd: '2026-04-20' })
  })

  it('resolves the year against the original message day, not the reply day', async () => {
    // Sent late on 2025-12-31 in Lisbon and answered after midnight: 02/07 is closest to 2025-07-02
    // from the first day and to 2026-07-02 from the second.
    const sentAt = Date.UTC(2025, 11, 31, 23, 30) / 1000
    const s = setup({
      pending: {
        ...question,
        originalSentAt: new Date(sentAt * 1000),
        expiresAt: new Date((sentAt + 30 * 60) * 1000),
      },
      classification: original,
    })

    await s.post(answer('02/07 a 10/07', sentAt + 10 * 60))

    expect(s.inserted[0]?.[0]).toMatchObject({ usageStart: '2025-07-02', usageEnd: '2025-07-10' })
  })

  it('also asks for the dates when an item states a period that is invalid', async () => {
    const s = setup({
      classification: {
        intent: 'ADD_EXPENSE',
        items: [{ ...stay, periodVague: false, usageStart: '2026-05-10', usageEnd: '2026-04-01' }],
      },
    })

    await s.post(updateWith('Airbnb 10/05 a 01/04 3000 reais', 42, askedAt))

    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(DATES_QUESTION)
    expect(s.createPendingRequest.mock.calls[0]?.[0].type).toBe('dates')
  })

  it('gives the dates to an item whose stated period is invalid', async () => {
    const invalid = {
      ...stay,
      periodVague: false,
      usageStart: '2026-05-10',
      usageEnd: '2026-04-01',
    }
    const s = setup({
      pending: question,
      classification: { intent: 'ADD_EXPENSE', items: [invalid, taxi] },
    })

    await s.post(answer('20/04 a 30/04'))

    expect(s.inserted[0]?.map((row) => [row.usageStart, row.usageEnd])).toEqual([
      ['2026-04-20', '2026-04-30'],
      ['2025-12-01', '2025-12-02'],
    ])
  })

  it('gives the dates to items without a stated period when none is read as vague', async () => {
    const s = setup({
      pending: question,
      classification: { intent: 'ADD_EXPENSE', items: [{ ...stay, periodVague: false }, taxi] },
    })

    await s.post(answer('20/04 a 30/04'))

    expect(s.inserted[0]?.map((row) => [row.usageStart, row.usageEnd])).toEqual([
      ['2026-04-20', '2026-04-30'],
      ['2025-12-01', '2025-12-02'],
    ])
  })

  it('keeps the question open when the classifier fails', async () => {
    const s = setup({ pending: question, classification: original })
    s.classify.mockRejectedValueOnce(new Error('down'))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await s.post(answer('20/04 a 30/04'))

    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.deletePendingRequest).not.toHaveBeenCalled()
  })

  it('treats a reply at or after expiry as a new message', async () => {
    const s = setup({ pending: question, classification: { intent: 'NONE', items: [] } })

    await s.post(answer('20/04 a 30/04', askedAt + 600))

    expect(s.classify.mock.calls[0]?.[0].text).toBe('20/04 a 30/04')
    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.deletePendingRequest).not.toHaveBeenCalled()
  })

  it.each([
    ['a reply that is not dates', 'abril', 777],
    ['a date that does not exist', '31/02', 777],
    ['a message that replies to nothing', '20/04', undefined],
    ['a reply to another message', '20/04', 778],
  ])('does not consume the question for %s', async (_case, text, replyTo) => {
    const s = setup({ pending: question, classification: { intent: 'NONE', items: [] } })

    await s.post(updateWith(text, reply, askedAt + 120, replyTo))

    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.deletePendingRequest).not.toHaveBeenCalled()
    expect(s.classify.mock.calls[0]?.[0].text).toBe(text)
  })

  it('does not consume the question for another author', async () => {
    const s = setup({
      pending: { ...question, userId: ana.id + 1 },
      classification: { intent: 'NONE', items: [] },
    })

    await s.post(answer('20/04 a 30/04'))

    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.deletePendingRequest).not.toHaveBeenCalled()
  })

  it('only re-confirms a redelivered reply and closes the question left open', async () => {
    const stored = {
      id: 1,
      itemIndex: 0,
      telegramBotMessageId: null,
      originalAmount: '3000.00',
      originalCurrency: 'BRL',
      baseAmount: '3000.00',
      conversionStatus: 'converted',
      category: 'lodging',
      description: 'Airbnb',
    } as StoredExpense
    const s = setup({ pending: question, existing: [stored], classification: original })

    await s.post(answer('20/04 a 30/04'))

    expect(s.classify).not.toHaveBeenCalled()
    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.sendMessage).toHaveBeenCalledTimes(1)
    expect(s.deletePendingRequest).toHaveBeenCalledWith({
      telegramBotMessageId: 777,
      userId: ana.id,
    })
  })
})

describe('answering the currency question when the period is vague too', () => {
  const sentAt = askedAt
  const replyAt = askedAt + 120
  const currencyQuestion: PendingRequest = {
    id: 4,
    userId: ana.id,
    type: 'currency',
    originalMessage: 'Airbnb abril 3000',
    originalSentAt: new Date(sentAt * 1000),
    telegramBotMessageId: 777,
    expiresAt: new Date((sentAt + 600) * 1000),
    createdAt: new Date(sentAt * 1000),
  }

  it('saves nothing, asks for the dates and carries the currency to the new request', async () => {
    const s = setup({
      pending: currencyQuestion,
      now: new Date(replyAt * 1000),
      classification: { intent: 'ADD_EXPENSE', items: [{ ...stay, currency: null }] },
    })

    await s.post(updateWith('reais', 50, replyAt, 777))

    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.sendMessage).toHaveBeenCalledWith({
      chatId: -100123,
      text: DATES_QUESTION,
      replyToMessageId: 50,
    })
    expect(s.createPendingRequest).toHaveBeenCalledWith({
      userId: ana.id,
      type: 'dates',
      originalMessage: 'Airbnb abril 3000 (BRL)',
      telegramBotMessageId: 777,
      originalSentAt: new Date(sentAt * 1000),
      expiresAt: new Date((replyAt + 600) * 1000),
    })
    expect(s.deletePendingRequest).toHaveBeenCalledWith({
      telegramBotMessageId: 777,
      userId: ana.id,
    })
  })
})

describe('a dates answer whose original lost its currency', () => {
  const replyAt = askedAt + 120
  const datesQuestion = (originalMessage: string): PendingRequest => ({
    id: 5,
    userId: ana.id,
    type: 'dates',
    originalMessage,
    originalSentAt: new Date(askedAt * 1000),
    telegramBotMessageId: 777,
    expiresAt: new Date((askedAt + 600) * 1000),
    createdAt: new Date(askedAt * 1000),
  })
  const noCurrency: Classification = {
    intent: 'ADD_EXPENSE',
    items: [{ ...stay, currency: null }],
  }

  it('takes the currency noted by the earlier currency answer', async () => {
    const s = setup({
      pending: datesQuestion('Airbnb abril 3000 (EUR)'),
      classification: noCurrency,
      now: new Date(replyAt * 1000),
    })

    await s.post(updateWith('20/04 a 30/04', 50, replyAt, 777))

    const rows = s.inserted[0] ?? []
    expect(rows.map((row) => [row.originalCurrency, row.usageStart, row.usageEnd])).toEqual([
      ['EUR', '2026-04-20', '2026-04-30'],
    ])
  })

  it('asks for the currency again instead of dropping the expense', async () => {
    const s = setup({
      pending: datesQuestion('Airbnb abril 3000'),
      classification: noCurrency,
      now: new Date(replyAt * 1000),
    })

    await s.post(updateWith('20/04 a 30/04', 50, replyAt, 777))

    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.sendMessage).toHaveBeenCalledWith({
      chatId: -100123,
      text: 'Qual moeda? Reais, euros, dólares…',
      replyToMessageId: 50,
    })
    expect(s.createPendingRequest).toHaveBeenCalledWith({
      userId: ana.id,
      type: 'currency',
      originalMessage: 'Airbnb abril 3000',
      telegramBotMessageId: 777,
      originalSentAt: new Date(askedAt * 1000),
      expiresAt: new Date((replyAt + 600) * 1000),
    })
    expect(s.deletePendingRequest).toHaveBeenCalledWith({
      telegramBotMessageId: 777,
      userId: ana.id,
    })
  })
})

describe('a redelivered dated expense replying to a currency question', () => {
  it('leaves the currency question open', async () => {
    const currencyQuestion: PendingRequest = {
      id: 6,
      userId: ana.id,
      type: 'currency',
      originalMessage: 'lunch 30',
      originalSentAt: new Date(askedAt * 1000),
      telegramBotMessageId: 777,
      expiresAt: new Date((askedAt + 600) * 1000),
      createdAt: new Date(askedAt * 1000),
    }
    const stored = {
      id: 1,
      itemIndex: 0,
      telegramBotMessageId: 900,
      originalAmount: '50.00',
      originalCurrency: 'BRL',
      baseAmount: '50.00',
      conversionStatus: 'converted',
      category: 'food',
      description: 'jantar',
    } as StoredExpense
    const s = setup({
      pending: currencyQuestion,
      existing: [stored],
      classification: { intent: 'NONE', items: [] },
    })

    await s.post(updateWith('jantar 20/04 50 reais', 50, askedAt + 120, 777))

    expect(s.deletePendingRequest).not.toHaveBeenCalled()
  })
})
