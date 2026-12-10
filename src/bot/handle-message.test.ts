import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import { BUDGET_NOT_IN_REAIS } from '../budget/budgets.ts'
import type { NewExpense, StoredExpense } from '../db/expenses.ts'
import type { NewPendingRequest, PendingRequest } from '../db/pending-requests.ts'
import { CATEGORY_LABELS_PT } from '../expenses/categories.ts'
import { HELP, NOT_UNDERSTOOD, TIMEZONE_NOT_RECOGNIZED } from '../expenses/replies.ts'
import type { Conversion } from '../fx/convert.ts'
import { type Classification, INTENTS } from '../llm/classify.ts'
import { createHandleMessage } from './handle-message.ts'

const ana = { id: 1, name: 'Ana' }

function updateWith(
  text: string,
  kind: 'message' | 'edited_message' = 'message',
  {
    messageId = 42,
    date = 1_765_000_000,
    replyTo,
  }: { messageId?: number; date?: number; replyTo?: number } = {},
) {
  return {
    update_id: 9,
    [kind]: {
      message_id: messageId,
      date,
      chat: { id: -100123, type: 'supergroup' },
      from: { id: 555, is_bot: false },
      text,
      ...(replyTo !== undefined && { reply_to_message: { message_id: replyTo } }),
    },
  }
}

const lunchItem = {
  amount: 25,
  currency: 'EUR',
  category: 'food',
  description: 'lunch',
  date: null,
} as const

function storedRow(id: number, botId: number | null): StoredExpense {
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
    telegramBotMessageId: botId,
    itemIndex: id - 1,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as StoredExpense
}

function setup({
  existing = [] as StoredExpense[],
  classification = { intent: 'NONE', items: [] } as Classification,
  classifyError,
  storedBudget,
  pending,
  now,
}: {
  existing?: StoredExpense[]
  classification?: Classification
  classifyError?: Error
  storedBudget?: { monthlyAmount: string; effectiveFrom: string }
  pending?: PendingRequest
  now?: Date
} = {}) {
  const inserted: NewExpense[][] = []
  const classify = vi.fn(async (_input: { text: string; now: Date; timezone: string }) => {
    if (classifyError) throw classifyError
    return classification
  })
  let timezone = 'Asia/Tokyo'
  const getTimezone = vi.fn(async () => timezone)
  const setTimezone = vi.fn(async (name: string, _userId: number) => {
    timezone = name
    return name
  })
  const convert = vi.fn(
    async (amount: number, _currency: string, _day: string): Promise<Conversion> => ({
      status: 'converted',
      baseAmount: amount * 6.25,
      rate: 6.25,
    }),
  )
  const insertExpenses = vi.fn(async (rows: NewExpense[]) => {
    inserted.push(rows)
  })
  const findExpensesByMessage = vi.fn(async () =>
    existing.length > 0
      ? existing
      : (inserted[0] ?? []).map(
          (row, i) => ({ ...storedRow(i + 1, null), ...row }) as StoredExpense,
        ),
  )
  const setBotMessageId = vi.fn(async (_ids: number[], _botMessageId: number) => {})
  const sendMessage = vi.fn(
    async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
      messageId: 777,
    }),
  )
  const setBudget = vi.fn(
    async (input: {
      amount: string
      effectiveFrom: string
      userId: number
      telegramUserMessageId: number
    }) => storedBudget ?? { monthlyAmount: input.amount, effectiveFrom: input.effectiveFrom },
  )
  const createPendingRequest = vi.fn(async (_row: NewPendingRequest) => {})
  // Mirrors the repo: the request is found only by its bot message and author, before it expires.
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
  const claimUpdate = vi.fn(async () => true)
  const releaseUpdate = vi.fn(async () => {})
  const app = createApp({
    pingDb: async () => {},
    webhookSecret: 's',
    findUser: async () => ana,
    claimUpdate,
    releaseUpdate,
    handleMessage: createHandleMessage({
      classify,
      getTimezone,
      convert,
      insertExpenses,
      findExpensesByMessage,
      setBotMessageId,
      sendMessage,
      setTimezone,
      setBudget,
      createPendingRequest,
      findPendingRequest,
      deletePendingRequest,
      ...(now && { now: () => now }),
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
    getTimezone,
    convert,
    insertExpenses,
    setBotMessageId,
    sendMessage,
    releaseUpdate,
    setTimezone,
    setBudget,
    createPendingRequest,
    findPendingRequest,
    deletePendingRequest,
  }
}

describe('createHandleMessage', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('does nothing for a redelivery whose rows are all replied to', async () => {
    const s = setup({
      existing: [storedRow(1, 700)],
      classification: { intent: 'ADD_EXPENSE', items: [lunchItem, lunchItem] },
    })

    const response = await s.post(updateWith('what is up'))

    expect(response.status).toBe(200)
    expect(s.classify).not.toHaveBeenCalled()
    expect(s.convert).not.toHaveBeenCalled()
    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.sendMessage).not.toHaveBeenCalled()
  })

  it('replies once from the stored rows on a redelivery with unreplied rows', async () => {
    const s = setup({ existing: [storedRow(1, null), storedRow(2, null)] })

    const response = await s.post(updateWith('25 eur lunch'))

    expect(response.status).toBe(200)
    expect(s.classify).not.toHaveBeenCalled()
    expect(s.convert).not.toHaveBeenCalled()
    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.sendMessage).toHaveBeenCalledTimes(1)
    expect(s.sendMessage.mock.calls[0]?.[0]).toMatchObject({
      chatId: -100123,
      replyToMessageId: 42,
    })
    expect(s.setBotMessageId).toHaveBeenCalledWith([1, 2], 777)
  })

  it('stores a simple message without the classifier and uses the stored timezone', async () => {
    const s = setup()

    const response = await s.post(updateWith('25 eur lunch'))

    expect(response.status).toBe(200)
    expect(s.getTimezone).toHaveBeenCalled()
    expect(s.classify).not.toHaveBeenCalled()
    expect(s.inserted).toHaveLength(1)
    expect(s.inserted[0]).toHaveLength(1)
    // 1_765_000_000 is 2025-12-06T05:46:40Z, already 14:46 on the 6th in Tokyo.
    expect(s.inserted[0]?.[0]).toMatchObject({ usageStart: '2025-12-06', originalCurrency: 'EUR' })
    expect(s.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('classifies free text with the timezone and the current time', async () => {
    const s = setup({ classification: { intent: 'ADD_EXPENSE', items: [lunchItem] } })
    const before = Date.now()

    await s.post(updateWith('had a nice lunch yesterday, 25 euros'))

    expect(s.classify).toHaveBeenCalledTimes(1)
    const input = s.classify.mock.calls[0]?.[0]
    expect(input?.text).toBe('had a nice lunch yesterday, 25 euros')
    expect(input?.timezone).toBe('Asia/Tokyo')
    expect(input?.now.getTime()).toBeGreaterThanOrEqual(before)
    expect(input?.now.getTime()).toBeLessThanOrEqual(Date.now())
    expect(s.inserted[0]).toHaveLength(1)
    expect(s.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('ignores an edited message even when the text parses', async () => {
    const s = setup()

    const response = await s.post(updateWith('25 eur lunch', 'edited_message'))

    expect(response.status).toBe(200)
    expect(s.classify).not.toHaveBeenCalled()
    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.sendMessage).not.toHaveBeenCalled()
  })

  it('answers HELP with one reply to the message and stores nothing', async () => {
    const s = setup({ classification: { intent: 'HELP', items: [] } })

    await s.post(updateWith('what can you do?'))

    expect(s.sendMessage).toHaveBeenCalledTimes(1)
    expect(s.sendMessage).toHaveBeenCalledWith({
      chatId: -100123,
      text: HELP,
      replyToMessageId: 42,
    })
    expect(s.insertExpenses).not.toHaveBeenCalled()
  })

  it('lists every category label in the HELP reply', async () => {
    const s = setup({ classification: { intent: 'HELP', items: [] } })

    await s.post(updateWith('what can you do?'))

    const text = s.sendMessage.mock.calls[0]?.[0].text
    for (const label of Object.values(CATEGORY_LABELS_PT)) expect(text).toContain(label)
  })

  it('confirms a multi-item classification in a single reply', async () => {
    const s = setup({
      classification: {
        intent: 'ADD_EXPENSE',
        items: [
          { amount: 50, currency: 'BRL', category: 'food', description: 'lunch', date: null },
          { amount: 20, currency: 'BRL', category: 'transport', description: 'uber', date: null },
        ],
      },
      now: new Date((1_765_000_000 + 30) * 1000),
    })

    await s.post(updateWith('lunch 50 reais and uber 20 reais'))

    expect(s.inserted[0]).toHaveLength(2)
    expect(s.sendMessage).toHaveBeenCalledTimes(1)
    const lines = s.sendMessage.mock.calls[0]?.[0].text.split('\n')
    expect(lines).toEqual([
      'Registrado: R$ 50,00 · alimentação · lunch',
      'Registrado: R$ 20,00 · transporte · uber',
    ])
  })

  it.each(INTENTS.filter((intent) => intent !== 'HELP' && intent !== 'GET_TIMEZONE'))(
    'sends and stores nothing for %s without items',
    async (intent) => {
      const s = setup({ classification: { intent, items: [] } as Classification })

      const response = await s.post(updateWith('some free text'))

      expect(response.status).toBe(200)
      expect(s.sendMessage).not.toHaveBeenCalled()
      expect(s.insertExpenses).not.toHaveBeenCalled()
    },
  )

  it('stores nothing and asks once for the currency when an item has none', async () => {
    const s = setup({
      now: new Date((1_765_000_000 + 30) * 1000),
      classification: {
        intent: 'ADD_EXPENSE',
        items: [
          { ...lunchItem, currency: 'BRL' },
          { ...lunchItem, currency: null },
        ],
      },
    })

    const response = await s.post(updateWith('lunch 25 and taxi 30'))

    expect(response.status).toBe(200)
    expect(s.convert).not.toHaveBeenCalled()
    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.sendMessage).toHaveBeenCalledTimes(1)
    expect(s.sendMessage).toHaveBeenCalledWith({
      chatId: -100123,
      text: 'Qual moeda de lunch (25)? Reais, euros, dólares…',
      replyToMessageId: 42,
    })
    expect(s.createPendingRequest).toHaveBeenCalledTimes(1)
    expect(s.createPendingRequest).toHaveBeenCalledWith({
      userId: ana.id,
      type: 'currency',
      originalMessage: 'lunch 25 and taxi 30',
      telegramBotMessageId: 777,
      originalSentAt: new Date(1_765_000_000 * 1000),
      // Ten minutes from when the question is asked.
      expiresAt: new Date((1_765_000_000 + 30 + 600) * 1000),
    })
  })

  it('opens the question window when it is asked if the message is handled late', async () => {
    const handledAt = (1_765_000_000 + 20 * 60) * 1000
    const s = setup({
      now: new Date(handledAt),
      classification: { intent: 'ADD_EXPENSE', items: [{ ...lunchItem, currency: null }] },
    })

    await s.post(updateWith('lunch 25'))

    expect(s.createPendingRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        originalSentAt: new Date(1_765_000_000 * 1000),
        expiresAt: new Date(handledAt + 600_000),
      }),
    )
  })

  it('returns 200 and keeps the claim when classify rejects, without logging the text', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const s = setup({ classifyError: new Error('both models failed') })

    const response = await s.post(updateWith('secret lunch words'))

    expect(response.status).toBe(200)
    expect(s.releaseUpdate).not.toHaveBeenCalled()
    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.sendMessage).toHaveBeenCalledOnce()
    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(NOT_UNDERSTOOD)
    expect(error).toHaveBeenCalled()
    expect(JSON.stringify(error.mock.calls)).not.toContain('secret lunch words')
  })

  it('returns 500 and releases the claim when the reply fails on a fresh insert', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const s = setup()
    s.sendMessage.mockRejectedValueOnce(new Error('telegram down'))

    const response = await s.post(updateWith('25 eur lunch'))

    expect(response.status).toBe(500)
    expect(s.releaseUpdate).toHaveBeenCalledWith(9)
  })

  it('returns 500 and releases the claim when the reply fails on a redelivery', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const s = setup({ existing: [storedRow(1, null)] })
    s.sendMessage.mockRejectedValueOnce(new Error('telegram down'))

    const response = await s.post(updateWith('25 eur lunch'))

    expect(response.status).toBe(500)
    expect(s.releaseUpdate).toHaveBeenCalledWith(9)
  })
})

describe('ADD_EXPENSE usage periods', () => {
  const classified = (item: Partial<Classification['items'][number]>): Classification => ({
    intent: 'ADD_EXPENSE',
    items: [{ ...lunchItem, currency: 'BRL', ...item }],
  })

  it.each([
    [
      'a stay',
      'Airbnb 20/04 to 20/05 3000 reais',
      { category: 'lodging' as const, usageStart: '2026-04-20', usageEnd: '2026-05-20' },
      ['2026-04-20', '2026-05-20'],
    ],
    [
      'a round-trip flight',
      'flight to Lisbon on 10/05, back 30/05, 4000 reais',
      {
        category: 'transport' as const,
        flight: true,
        usageStart: '2026-05-10',
        usageEnd: '2026-05-30',
      },
      ['2026-05-10', '2026-05-30'],
    ],
    // The update is sent 2025-12-06 in Asia/Tokyo, the fake group timezone.
    ['no period', 'lunch 50 reais downtown', {}, ['2025-12-06', '2025-12-06']],
  ])('stores the usage period of %s', async (_case, text, item, [usageStart, usageEnd]) => {
    const s = setup({ classification: classified(item) })

    await s.post(updateWith(text))

    expect(s.inserted[0]?.[0]).toMatchObject({ usageStart, usageEnd })
  })
})

describe('SET_TIMEZONE', () => {
  const setTo = (timezone: string): Classification => ({
    intent: 'SET_TIMEZONE',
    items: [],
    timezone,
  })

  it('stores the timezone and replies with it and its local time', async () => {
    const s = setup({ classification: setTo('Europe/Lisbon') })

    const response = await s.post(updateWith("we're in Lisbon now"))

    expect(response.status).toBe(200)
    expect(s.setTimezone).toHaveBeenCalledWith('Europe/Lisbon', ana.id)
    expect(s.sendMessage).toHaveBeenCalledTimes(1)
    // The update is sent at 2025-12-06 05:46:40 UTC, which is 05:46 in Lisbon.
    expect(s.sendMessage.mock.calls[0]?.[0]).toEqual({
      chatId: -100123,
      text: 'Fuso horário definido: Europe/Lisbon (05:46 agora).',
      replyToMessageId: 42,
    })
  })

  it('stores the name as the runtime spells it', async () => {
    const s = setup({ classification: setTo('europe/lisbon') })

    await s.post(updateWith('fuso europe/lisbon'))

    expect(s.setTimezone).toHaveBeenCalledWith('Europe/Lisbon', ana.id)
    expect(s.sendMessage.mock.calls[0]?.[0].text).toContain('Europe/Lisbon')
  })

  it.each(['Lisbon', 'Mars/Olympus', '+03:00'])(
    'asks for a city and changes nothing for %s',
    async (name) => {
      const s = setup({ classification: setTo(name) })

      await s.post(updateWith('we are somewhere'))

      expect(s.setTimezone).not.toHaveBeenCalled()
      expect(s.sendMessage).toHaveBeenCalledTimes(1)
      expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(TIMEZONE_NOT_RECOGNIZED)
    },
  )

  it('logs later expenses on the new local day', async () => {
    const s = setup({ classification: setTo('America/Los_Angeles') })
    await s.post(updateWith("we're in LA now"))
    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(
      'Fuso horário definido: America/Los_Angeles (21:46 agora).',
    )

    // 2025-12-06 05:46 UTC is still December 5 in Los Angeles, already December 6 in Tokyo.
    await s.post({ ...updateWith('25 eur lunch'), update_id: 10 })

    expect(s.inserted[0]?.[0]).toMatchObject({ usageStart: '2025-12-05', usageEnd: '2025-12-05' })
  })
})

describe('SET_BUDGET', () => {
  // The update is sent 2025-12-06 in Asia/Tokyo, the fake group timezone.
  const budgetOf = (budget: NonNullable<Classification['budget']>): Classification => ({
    intent: 'SET_BUDGET',
    items: [],
    budget,
  })

  it.each([
    ['no month: the current local month', null, null, '2025-12-01'],
    ['January in December: next January', 1, null, '2026-01-01'],
    ['December in December: this month', 12, null, '2025-12-01'],
  ])('saves the budget from %s and confirms it', async (_case, month, year, effectiveFrom) => {
    const s = setup({
      classification: budgetOf({ amount: 15000, currency: null, month, year }),
    })

    const response = await s.post(updateWith('a partir de janeiro nosso orçamento é 15 mil'))

    expect(response.status).toBe(200)
    expect(s.setBudget).toHaveBeenCalledWith({
      amount: '15000.00',
      effectiveFrom,
      userId: ana.id,
      telegramUserMessageId: 42,
    })
    expect(s.sendMessage).toHaveBeenCalledTimes(1)
    expect(s.sendMessage.mock.calls[0]?.[0]).toMatchObject({
      chatId: -100123,
      replyToMessageId: 42,
    })
    expect(s.sendMessage.mock.calls[0]?.[0].text).toContain('R$ 15.000,00')
    expect(s.insertExpenses).not.toHaveBeenCalled()
  })

  it('starts from the local month when it differs from the UTC one', async () => {
    const s = setup({
      classification: budgetOf({ amount: 15000, currency: null, month: null, year: null }),
    })
    // 2026-01-31 20:00 UTC is already February 1 in Asia/Tokyo.
    await s.post({
      update_id: 9,
      message: {
        message_id: 42,
        date: 1_769_889_600,
        chat: { id: -100123, type: 'supergroup' },
        from: { id: 555, is_bot: false },
        text: 'orçamento 15 mil',
      },
    })

    expect(s.setBudget).toHaveBeenCalledWith(
      expect.objectContaining({ effectiveFrom: '2026-02-01' }),
    )
  })

  it('confirms the stored budget when a redelivery reads the message differently', async () => {
    const s = setup({
      classification: budgetOf({ amount: 16000, currency: null, month: null, year: null }),
      storedBudget: { monthlyAmount: '15000.00', effectiveFrom: '2026-01-01' },
    })

    await s.post(updateWith('orçamento 15 mil a partir de janeiro'))

    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(
      'Orçamento de R$ 15.000,00 por mês a partir de janeiro de 2026.',
    )
  })

  it('accepts a budget stated in reais', async () => {
    const s = setup({
      classification: budgetOf({ amount: 9000, currency: 'BRL', month: null, year: null }),
    })

    await s.post(updateWith('orçamento 9 mil reais'))

    expect(s.setBudget).toHaveBeenCalledTimes(1)
  })

  it('asks for reais and saves nothing for a budget in another currency', async () => {
    const s = setup({
      classification: budgetOf({ amount: 3000, currency: 'EUR', month: null, year: null }),
    })

    await s.post(updateWith('our budget is 3000 euros'))

    expect(s.setBudget).not.toHaveBeenCalled()
    expect(s.sendMessage).toHaveBeenCalledTimes(1)
    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(BUDGET_NOT_IN_REAIS)
  })
})

describe('answering the currency question', () => {
  const askedAt = 1_765_000_000
  const reply = 50
  const question: PendingRequest = {
    id: 3,
    userId: ana.id,
    type: 'currency',
    originalMessage: 'lunch 30 and taxi 12 usd',
    originalSentAt: new Date(askedAt * 1000),
    telegramBotMessageId: 777,
    expiresAt: new Date((askedAt + 600) * 1000),
    createdAt: new Date(askedAt * 1000),
  }
  const original: Classification = {
    intent: 'ADD_EXPENSE',
    items: [
      { ...lunchItem, amount: 30, currency: null },
      { ...lunchItem, amount: 12, currency: 'USD', category: 'transport', description: 'taxi' },
    ],
  }
  const answer = (text: string, date = askedAt + 120, replyTo = 777) =>
    updateWith(text, 'message', { messageId: reply, date, replyTo })

  it('completes the original expense with the reply currency and closes the question', async () => {
    const s = setup({ pending: question, classification: original })

    const response = await s.post(answer('euros'))

    expect(response.status).toBe(200)
    expect(s.classify).toHaveBeenCalledTimes(1)
    const input = s.classify.mock.calls[0]?.[0]
    expect(input?.text).toBe('lunch 30 and taxi 12 usd')
    expect(input?.now).toEqual(new Date(askedAt * 1000))
    const rows = s.inserted[0] ?? []
    expect(rows.map((row) => [row.originalAmount, row.originalCurrency])).toEqual([
      ['30.00', 'EUR'],
      ['12.00', 'USD'],
    ])
    expect(rows.every((row) => row.telegramUserMessageId === reply)).toBe(true)
    expect(rows.every((row) => row.purchasedAt.getTime() === askedAt * 1000)).toBe(true)
    expect(s.deletePendingRequest).toHaveBeenCalledWith({
      telegramBotMessageId: 777,
      userId: ana.id,
    })
    expect(s.sendMessage).toHaveBeenCalledTimes(1)
    expect(s.sendMessage.mock.calls[0]?.[0]).toMatchObject({ replyToMessageId: reply })
    expect(s.sendMessage.mock.calls[0]?.[0].text).toContain('Registrado: 30,00 EUR')
  })

  it('dates the expense by the original message when the window opened late', async () => {
    const lateQuestion = { ...question, expiresAt: new Date((askedAt + 30 * 60) * 1000) }
    const s = setup({ pending: lateQuestion, classification: original })

    await s.post(answer('euros', askedAt + 25 * 60))

    const rows = s.inserted[0] ?? []
    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.purchasedAt.getTime() === askedAt * 1000)).toBe(true)
    expect(s.classify.mock.calls[0]?.[0].now).toEqual(new Date(askedAt * 1000))
  })

  it('completes the expense with a bare ISO code', async () => {
    const s = setup({ pending: question, classification: original })

    await s.post(answer('ARS'))

    expect(s.inserted[0]?.[0]).toMatchObject({ originalAmount: '30.00', originalCurrency: 'ARS' })
  })

  it('treats a reply at or after expiry as a new message', async () => {
    const s = setup({ pending: question, classification: { intent: 'NONE', items: [] } })

    await s.post(answer('euros', askedAt + 600))

    expect(s.findPendingRequest).toHaveBeenCalledWith(
      expect.objectContaining({ at: new Date((askedAt + 600) * 1000) }),
    )
    expect(s.classify.mock.calls[0]?.[0].text).toBe('euros')
    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.deletePendingRequest).not.toHaveBeenCalled()
  })

  it.each([
    ['a message that replies to nothing', 'euros', undefined],
    ['a reply to another message', 'euros', 778],
    ['a reply with an amount of its own', 'paguei 5 euros', 777],
  ])('does not consume the question for %s', async (_case, text, replyTo) => {
    const s = setup({ pending: question, classification: { intent: 'NONE', items: [] } })

    await s.post(updateWith(text, 'message', { messageId: reply, date: askedAt + 120, replyTo }))

    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.deletePendingRequest).not.toHaveBeenCalled()
    expect(s.classify.mock.calls[0]?.[0].text).toBe(text)
  })

  it('does not consume the question for another author', async () => {
    const s = setup({
      pending: { ...question, userId: ana.id + 1 },
      classification: { intent: 'NONE', items: [] },
    })

    await s.post(answer('euros'))

    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.deletePendingRequest).not.toHaveBeenCalled()
  })

  it('only re-confirms a redelivered reply and closes a question left open', async () => {
    const s = setup({ pending: question, existing: [storedRow(1, null)] })

    await s.post(answer('euros'))

    expect(s.classify).not.toHaveBeenCalled()
    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.sendMessage).toHaveBeenCalledTimes(1)
    expect(s.deletePendingRequest).toHaveBeenCalledWith({
      telegramBotMessageId: 777,
      userId: ana.id,
    })
  })

  it('keeps the question open on a redelivered reply that was an expense of its own', async () => {
    const s = setup({ pending: question, existing: [storedRow(1, 700)] })

    await s.post(answer('paguei 5 euros'))

    expect(s.deletePendingRequest).not.toHaveBeenCalled()
  })

  it('keeps the question open when the classifier fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const s = setup({ pending: question, classifyError: new Error('both models failed') })

    const response = await s.post(answer('euros'))

    expect(response.status).toBe(200)
    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.deletePendingRequest).not.toHaveBeenCalled()
  })

  it('closes the question and saves nothing when the original is no longer an expense', async () => {
    const s = setup({ pending: question, classification: { intent: 'NONE', items: [] } })

    await s.post(answer('euros'))

    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.deletePendingRequest).toHaveBeenCalledTimes(1)
  })
})
