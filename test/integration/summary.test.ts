import { inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import {
  findMonthExpensesWithAuthor,
  insertExpenses,
  type NewExpense,
} from '../../src/db/expenses.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { expenses, users } from '../../src/db/schema.ts'
import { getTimezone } from '../../src/db/settings.ts'
import { parseEnv } from '../../src/env.ts'
import { getMonthSummary } from '../../src/expenses/summary.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real Telegram ids, so cleanup never touches rows a running bot wrote.
const telegramUserIds = [9_000_000_141, 9_000_000_142]
const messageIds = [
  9_000_000_341, 9_000_000_342, 9_000_000_343, 9_000_000_344, 9_000_000_345, 9_000_000_346,
]
const [m1, m2, m3, m4, m5, m6] = messageIds as [number, number, number, number, number, number]
let ana: number
let bruno: number

beforeAll(() => runMigrations(DATABASE_URL))
beforeEach(async () => {
  const rows = await db
    .insert(users)
    .values([
      { telegramUserId: telegramUserIds[0] as number, name: 'Ana' },
      { telegramUserId: telegramUserIds[1] as number, name: 'Bruno' },
    ])
    .returning({ id: users.id, telegramUserId: users.telegramUserId })
  const idOf = (telegramUserId: number) =>
    rows.find((r) => r.telegramUserId === telegramUserId)?.id ??
    expect.unreachable('user insert returned no row')
  ana = idOf(telegramUserIds[0] as number)
  bruno = idOf(telegramUserIds[1] as number)
})
afterEach(async () => {
  await db.delete(expenses).where(inArray(expenses.telegramUserMessageId, messageIds))
  await db.delete(users).where(inArray(users.telegramUserId, telegramUserIds))
})
afterAll(() => database.close())

function expense(messageId: number, overrides: Partial<NewExpense>): NewExpense {
  return {
    userId: ana,
    originalAmount: '100.00',
    originalCurrency: 'BRL',
    baseAmount: '100.00',
    exchangeRate: '1',
    conversionStatus: 'converted',
    category: 'food',
    description: 'item',
    purchasedAt: new Date('2026-04-10T12:00:00.000Z'),
    usageStart: '2026-04-10',
    usageEnd: '2026-04-10',
    telegramUserMessageId: messageId,
    itemIndex: 0,
    ...overrides,
  }
}

it('summarizes live expenses by usage month, skipping deleted ones and counting pending ones', async () => {
  await insertExpenses(db, [
    expense(m1, { category: 'food', baseAmount: '250.00' }),
    expense(m2, {
      userId: bruno,
      category: 'lodging',
      baseAmount: '3000.00',
      usageStart: '2026-04-20',
      usageEnd: '2026-05-20',
    }),
    expense(m3, { category: 'leisure', baseAmount: '999.00', deletedAt: new Date() }),
    expense(m4, {
      conversionStatus: 'pending',
      baseAmount: null,
      exchangeRate: null,
      originalCurrency: 'EUR',
    }),
    expense(m5, { usageStart: '2026-03-31', usageEnd: '2026-03-31' }),
  ])
  const timezone = await getTimezone(db)

  const summary = await getMonthSummary(
    {
      getTimezone: async () => timezone,
      findMonthExpensesWithAuthor: (start, end) => findMonthExpensesWithAuthor(db, start, end),
    },
    new Date('2026-04-15T12:00:00Z'),
  )

  expect(summary).toEqual({
    month: '2026-04',
    total: 135_000,
    byUser: [
      { name: 'Ana', cents: 25_000 },
      { name: 'Bruno', cents: 110_000 },
    ],
    byCategory: [
      { category: 'food', cents: 25_000 },
      { category: 'lodging', cents: 110_000 },
    ],
    pendingCount: 1,
  })
})

it('leaves out a pending stay whose only day in the month is its check-out', async () => {
  await insertExpenses(db, [
    expense(m6, {
      conversionStatus: 'pending',
      baseAmount: null,
      exchangeRate: null,
      originalCurrency: 'EUR',
      usageStart: '2026-03-25',
      usageEnd: '2026-04-01',
    }),
    expense(m1, { usageStart: '2026-04-01', usageEnd: '2026-04-01' }),
  ])

  const rows = await findMonthExpensesWithAuthor(db, '2026-04-01', '2026-04-30')

  expect(rows.map((row) => row.usageStart)).toEqual(['2026-04-01'])
})
