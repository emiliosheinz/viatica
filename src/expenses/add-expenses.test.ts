import { describe, expect, it, vi } from 'vitest'
import type { NewExpense, StoredExpense } from '../db/expenses.ts'
import type { Conversion } from '../fx/convert.ts'
import type { TelegramMessage } from '../telegram/update.ts'
import {
  addExpenses,
  cleanDescription,
  confirmExpenses,
  type ExpenseItem,
  statedUsage,
} from './add-expenses.ts'

const message: TelegramMessage = {
  updateId: 1,
  kind: 'message',
  messageId: 4242,
  chatId: -100123,
  telegramUserId: 555,
  text: 'x',
  sentAt: new Date('2026-12-09T01:30:00Z'),
}

const lunch: ExpenseItem = {
  amount: 25,
  currency: 'EUR',
  category: 'food',
  description: 'lunch',
  date: null,
}
const uber: ExpenseItem = {
  amount: 20,
  currency: 'BRL',
  category: 'transport',
  description: 'uber',
  date: null,
}

function stored(row: NewExpense, id: number, botId: number | null = null): StoredExpense {
  return {
    id,
    baseAmount: null,
    exchangeRate: null,
    itemIndex: 0,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...row,
    telegramBotMessageId: botId,
  } as StoredExpense
}

function setup({ botIds = [] as (number | null)[] } = {}) {
  const inserted: NewExpense[][] = []
  const convert = vi.fn(
    async (amount: number, currency: string, _day: string): Promise<Conversion> =>
      currency === 'BRL'
        ? { status: 'converted', baseAmount: amount, rate: 1 }
        : { status: 'converted', baseAmount: amount * 6.25, rate: 6.25 },
  )
  const insertExpenses = vi.fn(async (rows: NewExpense[]) => {
    inserted.push(rows)
  })
  const findExpensesByMessage = vi.fn(async () =>
    (inserted[0] ?? []).map((row, i) => stored(row, i + 1, botIds[i] ?? null)),
  )
  const setBotMessageId = vi.fn(async () => {})
  const sendMessage = vi.fn(
    async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
      messageId: 777,
    }),
  )
  return {
    inserted,
    convert,
    insertExpenses,
    findExpensesByMessage,
    setBotMessageId,
    sendMessage,
    deps: { convert, insertExpenses, findExpensesByMessage, setBotMessageId, sendMessage },
  }
}

const run = (
  s: ReturnType<typeof setup>,
  items: ExpenseItem[],
  sentMessage: TelegramMessage = message,
) =>
  addExpenses(s.deps, {
    userId: 7,
    message: sentMessage,
    items,
    timezone: 'America/Sao_Paulo',
  })

describe('addExpenses', () => {
  it('writes one row per item with indexes, user id, message id and original fields', async () => {
    const s = setup()
    await run(s, [lunch, uber, { ...uber, description: 'metro' }])

    const rows = s.inserted[0] as NewExpense[]
    expect(rows.map((r) => r.itemIndex)).toEqual([0, 1, 2])
    expect(rows.every((r) => r.userId === 7 && r.telegramUserMessageId === 4242)).toBe(true)
    expect(rows[0]).toMatchObject({
      originalAmount: '25.00',
      originalCurrency: 'EUR',
      category: 'food',
      description: 'lunch',
    })
  })

  it('stamps a dated item at noon UTC and an undated item at the send time', async () => {
    const s = setup()
    await run(s, [{ ...lunch, date: '2026-12-05' }, uber])

    const rows = s.inserted[0] as NewExpense[]
    expect(rows[0]?.purchasedAt).toEqual(new Date('2026-12-05T12:00:00Z'))
    expect(rows[1]?.purchasedAt).toEqual(message.sentAt)
  })

  it('keeps the stated date as the usage day in a timezone ahead of UTC+12', async () => {
    const s = setup()
    await addExpenses(s.deps, {
      userId: 7,
      message,
      items: [{ ...lunch, date: '2026-12-05' }],
      timezone: 'Pacific/Auckland',
    })

    expect(s.convert).toHaveBeenCalledWith(25, 'EUR', '2026-12-05')
    expect(s.inserted[0]?.[0]).toMatchObject({ usageStart: '2026-12-05', usageEnd: '2026-12-05' })
  })

  it('converts with the UTC rate day and stores the local usage day', async () => {
    const s = setup()
    await run(s, [lunch])

    expect(s.convert).toHaveBeenCalledWith(25, 'EUR', '2026-12-09')
    expect(s.inserted[0]?.[0]).toMatchObject({ usageStart: '2026-12-08', usageEnd: '2026-12-08' })
  })

  it('stores base amount, rate and status for converted items and nulls for pending ones', async () => {
    const s = setup()
    s.convert.mockImplementation(async (_a, currency) =>
      currency === 'EUR'
        ? { status: 'converted', baseAmount: 156.25, rate: 6.25 }
        : { status: 'pending' },
    )
    await run(s, [lunch, { ...lunch, currency: 'USD' }])

    const rows = s.inserted[0] as NewExpense[]
    expect(rows[0]).toMatchObject({
      baseAmount: '156.25',
      exchangeRate: '6.25',
      conversionStatus: 'converted',
    })
    expect(rows[1]).toMatchObject({
      baseAmount: null,
      exchangeRate: null,
      conversionStatus: 'pending',
    })
  })

  it('stores a BRL item with rate 1 and the same base amount', async () => {
    const s = setup()
    await run(s, [{ ...uber, amount: 50 }])

    expect(s.inserted[0]?.[0]).toMatchObject({
      baseAmount: '50.00',
      exchangeRate: '1',
      conversionStatus: 'converted',
    })
  })

  it('sends one reply with a Registrado line per item', async () => {
    const s = setup()
    await run(s, [lunch, uber])

    expect(s.sendMessage).toHaveBeenCalledTimes(1)
    const text = s.sendMessage.mock.calls[0]?.[0].text as string
    const lines = text.split('\n')
    expect(lines).toHaveLength(2)
    expect(lines.every((line) => line.startsWith('Registrado:'))).toBe(true)
    expect(lines[0]).toContain('lunch')
    expect(lines[1]).toContain('uber')
  })

  it('replies to the user message and stores the reply id on the stored rows', async () => {
    const s = setup()
    await run(s, [lunch, uber, uber])

    expect(s.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: -100123, replyToMessageId: 4242 }),
    )
    expect(s.setBotMessageId).toHaveBeenCalledWith([1, 2, 3], 777)
  })

  it('saves, converts and sends nothing when any item currency is null', async () => {
    const s = setup()
    await run(s, [uber, { ...uber, currency: null }])

    expect(s.convert).not.toHaveBeenCalled()
    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.sendMessage).not.toHaveBeenCalled()
  })

  it('sends nothing when no rows are found after the insert', async () => {
    const s = setup()
    s.findExpensesByMessage.mockResolvedValue([])
    await run(s, [lunch])

    expect(s.insertExpenses).toHaveBeenCalledTimes(1)
    expect(s.sendMessage).not.toHaveBeenCalled()
  })

  it('lets a rejecting sendMessage bubble and sets no ids', async () => {
    const s = setup()
    s.sendMessage.mockRejectedValue(new Error('telegram down'))

    await expect(run(s, [lunch])).rejects.toThrow('telegram down')
    expect(s.setBotMessageId).not.toHaveBeenCalled()
  })
})

describe('confirmExpenses', () => {
  const rowOf = (item: ExpenseItem, id: number, botId: number | null, itemIndex: number) =>
    stored(
      {
        userId: 7,
        originalAmount: item.amount.toFixed(2),
        originalCurrency: item.currency as string,
        baseAmount: item.amount.toFixed(2),
        exchangeRate: '1',
        conversionStatus: 'converted',
        category: item.category,
        description: item.description,
        purchasedAt: message.sentAt,
        usageStart: '2026-12-08',
        usageEnd: '2026-12-08',
        telegramUserMessageId: 4242,
        itemIndex,
      },
      id,
      botId,
    )

  it('replies once from the unreplied rows only and sets the id on those rows', async () => {
    const s = setup()
    await confirmExpenses(s.deps, message, [
      rowOf(uber, 10, 500, 0),
      rowOf({ ...uber, description: 'metro' }, 11, null, 1),
    ])

    expect(s.sendMessage).toHaveBeenCalledTimes(1)
    const text = s.sendMessage.mock.calls[0]?.[0].text as string
    expect(text).toContain('metro')
    expect(text).not.toContain('uber')
    expect(s.setBotMessageId).toHaveBeenCalledWith([11], 777)
  })

  it('sends nothing when every row already has a bot message id', async () => {
    const s = setup()
    await confirmExpenses(s.deps, message, [rowOf(uber, 10, 500, 0)])

    expect(s.sendMessage).not.toHaveBeenCalled()
    expect(s.setBotMessageId).not.toHaveBeenCalled()
  })
})

describe('usage period', () => {
  const stay: ExpenseItem = {
    amount: 3000,
    currency: 'BRL',
    category: 'lodging',
    description: 'Airbnb',
    date: null,
    usageStart: '2026-04-20',
    usageEnd: '2026-05-20',
  }

  it('stores a stay from check-in to check-out', async () => {
    const s = setup()
    await run(s, [stay])

    expect(s.inserted[0]?.[0]).toMatchObject({ usageStart: '2026-04-20', usageEnd: '2026-05-20' })
  })

  it('stores a period with only a start as that single day', async () => {
    const s = setup()
    await run(s, [{ ...stay, category: 'transport', usageStart: '2026-05-10', usageEnd: null }])

    expect(s.inserted[0]?.[0]).toMatchObject({ usageStart: '2026-05-10', usageEnd: '2026-05-10' })
  })

  it.each([
    ['no period', { usageStart: null, usageEnd: null }],
    ['an end before the start', { usageStart: '2026-05-20', usageEnd: '2026-04-20' }],
    ['a vague period', { usageStart: '2026-04-01', usageEnd: '2026-04-30', periodVague: true }],
    ['only an end', { usageStart: null, usageEnd: '2026-05-20' }],
  ])('uses the local purchase day for %s', async (_case, period) => {
    const s = setup()
    await run(s, [{ ...stay, ...period }])

    // 2026-12-09 01:30 UTC is still December 8 in São Paulo.
    expect(s.inserted[0]?.[0]).toMatchObject({ usageStart: '2026-12-08', usageEnd: '2026-12-08' })
  })
})

describe('statedUsage', () => {
  const item: ExpenseItem = {
    amount: 1,
    currency: 'BRL',
    category: 'lodging',
    description: 'hotel',
    date: null,
  }

  it('rejects an inverted period at the zod boundary', () => {
    expect(statedUsage({ ...item, usageStart: '2026-05-20', usageEnd: '2026-05-19' })).toBeNull()
  })

  it('moves the end of a stay across New Year into the next year', () => {
    expect(statedUsage({ ...item, usageStart: '2026-12-28', usageEnd: '2026-01-05' })).toEqual({
      usageStart: '2026-12-28',
      usageEnd: '2027-01-05',
    })
  })

  it.each([
    ['a period longer than three months', '2026-12-28', '2026-04-05'],
    ['an end one day before the start', '2026-05-20', '2026-05-19'],
    ['an end more than a year before the start', '2026-12-28', '2025-01-05'],
  ])('still rejects %s', (_case, usageStart, usageEnd) => {
    expect(statedUsage({ ...item, usageStart, usageEnd })).toBeNull()
  })

  it('accepts a one-day period', () => {
    expect(statedUsage({ ...item, usageStart: '2026-05-20', usageEnd: '2026-05-20' })).toEqual({
      usageStart: '2026-05-20',
      usageEnd: '2026-05-20',
    })
  })
})

describe('cleanDescription', () => {
  it.each([
    ['🍕 30 reais', 'food', '🍕'],
    ['gastei 30 reais', 'food', 'gastei'],
    ['30 reais', 'food', 'alimentação'],
    ['R$30', 'transport', 'transporte'],
    ['€ 5 café', 'food', 'café'],
    ['Airbnb Lisboa', 'lodging', 'Airbnb Lisboa'],
    ['2 cafés', 'food', '2 cafés'],
    ['café 5 euros.', 'food', 'café'],
    ['Hotel Real', 'lodging', 'Hotel Real'],
    ['ingresso Real Madrid', 'leisure', 'ingresso Real Madrid'],
    ['Pho Dong', 'food', 'Pho Dong'],
  ] as const)('%s -> %s', (input, category, expected) => {
    expect(cleanDescription(input, category)).toBe(expected)
  })
})

describe('addExpenses description', () => {
  it('stores the cleaned description', async () => {
    const s = setup()
    await run(s, [{ ...lunch, description: '🍕 30 reais' }])
    expect(s.inserted[0]?.[0]?.description).toBe('🍕')
  })
})
