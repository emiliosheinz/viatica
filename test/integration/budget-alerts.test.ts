import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { budgetNotes } from '../../src/budget/alerts.ts'
import { claimBudgetAlert } from '../../src/db/budget-alerts.ts'
import { getBudgetForMonth, setBudget } from '../../src/db/budgets.ts'
import { createDb } from '../../src/db/client.ts'
import { findMonthExpenses, insertExpenses, type NewExpense } from '../../src/db/expenses.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { budgetAlerts, budgets, expenses, users } from '../../src/db/schema.ts'
import { parseEnv } from '../../src/env.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real Telegram ids and in a year no real month reaches, so cleanup touches only our rows.
const telegramUserId = 9_000_000_901
const messageIds = [9_000_000_911, 9_000_000_912, 9_000_000_913]
const [m1, m2, m3] = messageIds as [number, number, number]
const alertMonths = ['2031-04-01', '2031-05-01']
const now = new Date('2031-03-10T15:00:00Z')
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
    effectiveFrom: '2031-01-01',
    userId,
    telegramUserMessageId: 9_000_000_990,
  })
})
// Budgets have no owner key to scope by, so this file owns the whole table while it runs.
afterEach(async () => {
  await db.delete(budgetAlerts).where(inArray(budgetAlerts.month, alertMonths))
  await db.delete(expenses).where(inArray(expenses.telegramUserMessageId, messageIds))
  await db.delete(budgets)
  await db.delete(users).where(eq(users.telegramUserId, telegramUserId))
})
afterAll(() => database.close())

function expense(messageId: number, baseAmount: string, day: string): NewExpense {
  return {
    userId,
    originalAmount: baseAmount,
    originalCurrency: 'BRL',
    baseAmount,
    exchangeRate: '1',
    conversionStatus: 'converted',
    category: 'food',
    description: 'jantar',
    purchasedAt: new Date('2031-03-10T15:00:00.000Z'),
    usageStart: day,
    usageEnd: day,
    telegramUserMessageId: messageId,
    itemIndex: 0,
  }
}

const deps = {
  getTimezone: async () => 'America/Sao_Paulo',
  getBudgetForMonth: (monthStart: string) => getBudgetForMonth(db, monthStart),
  findMonthExpenses: (monthStart: string, monthEnd: string) =>
    findMonthExpenses(db, monthStart, monthEnd),
  claimBudgetAlert: (monthStart: string) => claimBudgetAlert(db, monthStart),
}

describe('claimBudgetAlert', () => {
  it('is true for the first claim of a month and false after', async () => {
    expect(await claimBudgetAlert(db, '2031-04-01')).toBe(true)
    expect(await claimBudgetAlert(db, '2031-04-01')).toBe(false)
    expect(await claimBudgetAlert(db, '2031-05-01')).toBe(true)
  })
})

describe('budgetNotes with the database', () => {
  it('alerts once, even after the crossing row is deleted', async () => {
    const [first] = await insertExpenses(db, [expense(m1, '12100.00', '2031-04-05')])
    expect(await budgetNotes(deps, first ? [first] : [], now)).toEqual([
      'Lançado para abril de 2031: R$ 12.100,00 comprometidos de R$ 15.000,00.',
      'Os gastos de abril de 2031 chegaram a 80% do orçamento (R$ 12.100,00 de R$ 15.000,00).',
    ])

    await db.delete(expenses).where(eq(expenses.telegramUserMessageId, m1))
    const [second] = await insertExpenses(db, [expense(m2, '12100.00', '2031-04-06')])
    expect(await budgetNotes(deps, second ? [second] : [], now)).toEqual([
      'Lançado para abril de 2031: R$ 12.100,00 comprometidos de R$ 15.000,00.',
    ])
  })

  it('counts a new row together with the stored ones', async () => {
    await insertExpenses(db, [expense(m3, '7000.00', '2031-04-05')])
    const [added] = await insertExpenses(db, [expense(m1, '300.00', '2031-04-06')])
    expect(await budgetNotes(deps, added ? [added] : [], now)).toEqual([
      'Lançado para abril de 2031: R$ 7.300,00 comprometidos de R$ 15.000,00.',
    ])
  })
})
