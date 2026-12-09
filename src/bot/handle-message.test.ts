import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import { BUDGET_NOT_IN_REAIS } from '../budget/budgets.ts'
import type { NewExpense, StoredExpense } from '../db/expenses.ts'
import { CATEGORY_LABELS_PT } from '../expenses/categories.ts'
import { HELP } from '../expenses/replies.ts'
import type { Conversion } from '../fx/convert.ts'
import { type Classification, INTENTS } from '../llm/classify.ts'
import { createHandleMessage } from './handle-message.ts'

const ana = { id: 1, name: 'Ana' }

function updateWith(text: string, kind: 'message' | 'edited_message' = 'message') {
  return {
    update_id: 9,
    [kind]: {
      message_id: 42,
      date: 1_765_000_000,
      chat: { id: -100123, type: 'supergroup' },
      from: { id: 555, is_bot: false },
      text,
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
}: {
  existing?: StoredExpense[]
  classification?: Classification
  classifyError?: Error
  storedBudget?: { monthlyAmount: string; effectiveFrom: string }
} = {}) {
  const inserted: NewExpense[][] = []
  const classify = vi.fn(async (_input: { text: string; now: Date; timezone: string }) => {
    if (classifyError) throw classifyError
    return classification
  })
  const getTimezone = vi.fn(async () => 'Asia/Tokyo')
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
      setBudget,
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
    setBudget,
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
    expect(s.getTimezone).toHaveBeenCalledTimes(1)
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

  it.each(INTENTS.filter((intent) => intent !== 'HELP'))(
    'sends and stores nothing for %s without items',
    async (intent) => {
      const s = setup({ classification: { intent, items: [] } as Classification })

      const response = await s.post(updateWith('some free text'))

      expect(response.status).toBe(200)
      expect(s.sendMessage).not.toHaveBeenCalled()
      expect(s.insertExpenses).not.toHaveBeenCalled()
    },
  )

  it('sends and stores nothing when an item has no currency', async () => {
    const s = setup({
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
    expect(s.sendMessage).not.toHaveBeenCalled()
  })

  it('returns 200 and keeps the claim when classify rejects, without logging the text', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const s = setup({ classifyError: new Error('both models failed') })

    const response = await s.post(updateWith('secret lunch words'))

    expect(response.status).toBe(200)
    expect(s.releaseUpdate).not.toHaveBeenCalled()
    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.sendMessage).not.toHaveBeenCalled()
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
