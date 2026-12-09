import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getDailyBalance } from '../../src/budget/daily-limit.ts'
import { getBudgetForMonth, setBudget } from '../../src/db/budgets.ts'
import { createDb } from '../../src/db/client.ts'
import { findMonthExpenses, insertExpenses, type NewExpense } from '../../src/db/expenses.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { budgets, expenses, users } from '../../src/db/schema.ts'
import { parseEnv } from '../../src/env.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real Telegram ids, so cleanup never touches rows a running bot wrote.
const telegramUserId = 9_000_000_801
const messageIds = [9_000_000_811, 9_000_000_812, 9_000_000_813, 9_000_000_814, 9_000_000_815]
const [m1, m2, m3, m4, m5] = messageIds as [number, number, number, number, number]
let userId: number

beforeAll(() => runMigrations(DATABASE_URL))
beforeEach(async () => {
  const [user] = await db
    .insert(users)
    .values({ telegramUserId, name: 'Ana' })
    .returning({ id: users.id })
  userId = user?.id ?? expect.unreachable('user insert returned no row')
  await setBudget(db, {
    amount: '15000.00',
    effectiveFrom: '2026-04-01',
    userId,
    telegramUserMessageId: 9_000_000_890,
  })
})
// Budgets have no owner key to scope by, so this file owns the whole table while it runs.
afterEach(async () => {
  await db.delete(expenses).where(inArray(expenses.telegramUserMessageId, messageIds))
  await db.delete(budgets)
  await db.delete(users).where(eq(users.telegramUserId, telegramUserId))
})
afterAll(() => database.close())

function expense(messageId: number, overrides: Partial<NewExpense> = {}) {
  return {
    userId,
    originalAmount: '100.00',
    originalCurrency: 'BRL',
    baseAmount: '100.00',
    exchangeRate: '1',
    conversionStatus: 'converted',
    category: 'food',
    description: 'lunch',
    purchasedAt: new Date('2026-04-15T15:00:00.000Z'),
    usageStart: '2026-04-15',
    usageEnd: '2026-04-15',
    telegramUserMessageId: messageId,
    itemIndex: 0,
    ...overrides,
  } satisfies NewExpense
}

const balanceAt = (instant: string) =>
  getDailyBalance(
    {
      getTimezone: async () => 'America/Sao_Paulo',
      getBudgetForMonth: (monthStart) => getBudgetForMonth(db, monthStart),
      findMonthExpenses: (start, end) => findMonthExpenses(db, start, end),
    },
    new Date(instant),
  )

describe('findMonthExpenses', () => {
  it('returns converted rows that overlap the month, including stays that cross its edges', async () => {
    await insertExpenses(db, [
      expense(m1, { usageStart: '2026-03-25', usageEnd: '2026-04-02' }),
      expense(m2, { usageStart: '2026-04-29', usageEnd: '2026-05-03' }),
      expense(m3, { usageStart: '2026-03-10', usageEnd: '2026-03-12' }),
      expense(m4, { usageStart: '2026-05-01', usageEnd: '2026-05-01' }),
    ])

    const rows = await findMonthExpenses(db, '2026-04-01', '2026-04-30')

    expect(rows.map((row) => row.usageStart).sort()).toEqual(['2026-03-25', '2026-04-29'])
  })

  it('skips soft-deleted and pending rows', async () => {
    await insertExpenses(db, [
      expense(m1),
      expense(m2),
      expense(m3, { conversionStatus: 'pending', baseAmount: null, exchangeRate: null }),
    ])
    await db
      .update(expenses)
      .set({ deletedAt: new Date() })
      .where(eq(expenses.telegramUserMessageId, m2))

    const rows = await findMonthExpenses(db, '2026-04-01', '2026-04-30')

    expect(rows).toHaveLength(1)
  })
})

describe('getDailyBalance against the database', () => {
  it('counts an expense sent after local midnight UTC on the local day it was made', async () => {
    // 02:00Z on Apr 16 is still Apr 15 in Sao Paulo.
    await insertExpenses(db, [
      expense(m1, {
        purchasedAt: new Date('2026-04-16T02:00:00.000Z'),
        usageStart: '2026-04-15',
        usageEnd: '2026-04-15',
      }),
    ])

    expect((await balanceAt('2026-04-15T15:00:00Z'))?.spentToday).toBe(10_000)
    expect((await balanceAt('2026-04-16T15:00:00Z'))?.spentToday).toBe(0)
  })

  it('ignores soft-deleted and pending expenses', async () => {
    await insertExpenses(db, [
      expense(m1, { usageStart: '2026-04-01', usageEnd: '2026-04-14', baseAmount: '4000.00' }),
      expense(m2, { baseAmount: '200.00' }),
      expense(m3, { baseAmount: '500.00' }),
      expense(m4, { conversionStatus: 'pending', baseAmount: null, exchangeRate: null }),
    ])
    await db
      .update(expenses)
      .set({ deletedAt: new Date() })
      .where(eq(expenses.telegramUserMessageId, m3))

    expect(await balanceAt('2026-04-15T15:00:00Z')).toEqual({
      dailyLimit: 68_750,
      spentToday: 20_000,
      leftToday: 48_750,
    })
  })

  it('spreads a stay bought in March over its April nights', async () => {
    await insertExpenses(db, [
      expense(m5, {
        baseAmount: '3000.00',
        purchasedAt: new Date('2026-03-20T15:00:00.000Z'),
        usageStart: '2026-04-21',
        usageEnd: '2026-05-01',
      }),
    ])

    expect((await balanceAt('2026-04-01T15:00:00Z'))?.dailyLimit).toBe(40_000)
  })

  it('is null when the month has no budget', async () => {
    await db.delete(budgets)

    expect(await balanceAt('2026-04-15T15:00:00Z')).toBeNull()
  })
})
