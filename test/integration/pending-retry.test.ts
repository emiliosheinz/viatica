import { and, eq, gte, inArray, lte } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import { findRate, saveRates } from '../../src/db/exchange-rates.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { findPendingExpenses, markConverted } from '../../src/db/pending-expenses.ts'
import { exchangeRates, expenses, users } from '../../src/db/schema.ts'
import { parseEnv } from '../../src/env.ts'
import { convertToBrl } from '../../src/fx/convert.ts'
import { convertPendingExpenses } from '../../src/jobs/daily.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far from real Telegram ids and days, so cleanup never touches rows a running bot wrote.
const telegramUserId = 9_000_000_501
const messageIds = [
  9_000_000_511, 9_000_000_512, 9_000_000_513, 9_000_000_514, 9_000_000_515, 9_000_000_516,
]
const inTestRange = and(
  gte(exchangeRates.date, '1990-04-01'),
  lte(exchangeRates.date, '1990-04-30'),
)
let userId: number

beforeAll(() => runMigrations(DATABASE_URL))
beforeEach(async () => {
  const [user] = await db
    .insert(users)
    .values({ telegramUserId, name: 'Pending' })
    .returning({ id: users.id })
  if (!user) throw new Error('user insert returned nothing')
  userId = user.id
  await saveRates(db, [
    { date: '1990-04-02', currency: 'EUR', rateToBrl: 6.25 },
    { date: '1990-04-03', currency: 'EUR', rateToBrl: 7 },
  ])
})
afterEach(async () => {
  await db.delete(expenses).where(inArray(expenses.telegramUserMessageId, messageIds))
  await db.delete(users).where(eq(users.telegramUserId, telegramUserId))
  await db.delete(exchangeRates).where(inTestRange)
})
afterAll(() => database.close())

function insertExpense(
  messageId: number,
  values: {
    currency: string
    purchasedAt: string
    status?: 'pending' | 'converted'
    deleted?: boolean
  },
) {
  const converted = values.status === 'converted'
  return db
    .insert(expenses)
    .values({
      userId,
      originalAmount: '25.00',
      originalCurrency: values.currency,
      baseAmount: converted ? '150.00' : null,
      exchangeRate: converted ? '6' : null,
      conversionStatus: values.status ?? 'pending',
      category: 'food',
      description: 'lunch',
      purchasedAt: new Date(values.purchasedAt),
      usageStart: values.purchasedAt.slice(0, 10),
      usageEnd: values.purchasedAt.slice(0, 10),
      telegramUserMessageId: messageId,
      deletedAt: values.deleted ? new Date('1990-04-10T00:00:00Z') : null,
      updatedAt: new Date('1990-04-10T00:00:00Z'),
    })
    .returning()
    .then(([row]) => row)
}

const reload = (id: number | undefined) =>
  db
    .select()
    .from(expenses)
    .where(eq(expenses.id, id ?? -1))
    .then(([row]) => row)

describe('convertPendingExpenses against Postgres', () => {
  it('converts what it can and leaves the rest untouched', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const convertible = await insertExpense(messageIds[0] ?? 0, {
      currency: 'EUR',
      purchasedAt: '1990-04-02T15:00:00Z',
    })
    const lateEvening = await insertExpense(messageIds[1] ?? 0, {
      currency: 'EUR',
      purchasedAt: '1990-04-02T23:30:00-03:00',
    })
    const noRate = await insertExpense(messageIds[2] ?? 0, {
      currency: 'USD',
      purchasedAt: '1990-04-20T12:00:00Z',
    })
    const deleted = await insertExpense(messageIds[3] ?? 0, {
      currency: 'EUR',
      purchasedAt: '1990-04-02T15:00:00Z',
      deleted: true,
    })
    const alreadyConverted = await insertExpense(messageIds[4] ?? 0, {
      currency: 'EUR',
      purchasedAt: '1990-04-02T15:00:00Z',
      status: 'converted',
    })
    // Stands in for a real pending expense in the shared database: convertible, but not this run's.
    const outsider = await insertExpense(messageIds[5] ?? 0, {
      currency: 'EUR',
      purchasedAt: '1990-04-02T15:00:00Z',
    })
    const fetchRates = vi.fn(async () => Promise.reject(new Error('Frankfurter is down')))
    const convert = vi.fn((amount: number, currency: string, day: string) =>
      convertToBrl(
        {
          findRate: (rateCurrency, rateDay) => findRate(db, rateCurrency, rateDay),
          saveRates: (rows) => saveRates(db, rows),
          fetchRates,
        },
        amount,
        currency,
        day,
      ),
    )

    // Only this test's rows: the shared database may hold real pending expenses that must stay as they are.
    const fixtureIds = new Set(
      [convertible, lateEvening, noRate, deleted, alreadyConverted].map((row) => row?.id),
    )
    await convertPendingExpenses({
      findPending: async () =>
        (await findPendingExpenses(db)).filter((expense) => fixtureIds.has(expense.id)),
      convert,
      markConverted: (expense, conversion) => markConverted(db, expense, conversion),
    })

    const afterConvertible = await reload(convertible?.id)
    expect(afterConvertible?.conversionStatus).toBe('converted')
    expect(Number(afterConvertible?.baseAmount)).toBe(156.25)
    expect(Number(afterConvertible?.exchangeRate)).toBe(6.25)
    expect(afterConvertible?.updatedAt.getTime()).toBeGreaterThan(
      new Date('1990-04-10T00:00:00Z').getTime(),
    )

    const afterLateEvening = await reload(lateEvening?.id)
    expect(Number(afterLateEvening?.baseAmount)).toBe(175)
    expect(Number(afterLateEvening?.exchangeRate)).toBe(7)

    const afterNoRate = await reload(noRate?.id)
    expect(afterNoRate).toEqual(noRate)

    expect(await reload(deleted?.id)).toEqual(deleted)
    expect(await reload(alreadyConverted?.id)).toEqual(alreadyConverted)
    expect(await reload(outsider?.id)).toEqual(outsider)
    expect(convert).toHaveBeenCalledTimes(3)
  })

  it('writes nothing when the expense changed after it was read', async () => {
    const row = await insertExpense(messageIds[0] ?? 0, {
      currency: 'EUR',
      purchasedAt: '1990-04-02T15:00:00Z',
    })
    if (!row) throw new Error('insert returned nothing')
    await db.update(expenses).set({ originalAmount: '30.00' }).where(eq(expenses.id, row.id))

    const written = await markConverted(db, row, { baseAmount: 156.25, rate: 6.25 })

    expect(written).toBe(false)
    expect((await reload(row.id))?.conversionStatus).toBe('pending')
  })

  it('writes nothing when the expense was deleted after it was read', async () => {
    const row = await insertExpense(messageIds[0] ?? 0, {
      currency: 'EUR',
      purchasedAt: '1990-04-02T15:00:00Z',
    })
    if (!row) throw new Error('insert returned nothing')
    await db.update(expenses).set({ deletedAt: new Date() }).where(eq(expenses.id, row.id))

    expect(await markConverted(db, row, { baseAmount: 156.25, rate: 6.25 })).toBe(false)
    expect((await reload(row.id))?.conversionStatus).toBe('pending')
  })
})
