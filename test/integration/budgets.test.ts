import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { findNextBudget, getBudgetForMonth, setBudget } from '../../src/db/budgets.ts'
import { createDb } from '../../src/db/client.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { budgets, users } from '../../src/db/schema.ts'
import { parseEnv } from '../../src/env.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real Telegram ids, so cleanup never touches rows a running bot wrote.
const telegramUserId = 9_000_000_601
let userId: number
// Far above real message ids, so they never collide with rows a running bot wrote.
let messageId = 9_000_000_700
const nextMessageId = () => messageId++

beforeAll(() => runMigrations(DATABASE_URL))
beforeEach(async () => {
  const [user] = await db
    .insert(users)
    .values({ telegramUserId, name: 'Ana' })
    .returning({ id: users.id })
  userId = user?.id ?? expect.unreachable('user insert returned no row')
})
// Budgets have no owner key to scope by, so this file owns the whole table while it runs.
afterEach(async () => {
  await db.delete(budgets)
  await db.delete(users).where(eq(users.telegramUserId, telegramUserId))
})
afterAll(() => database.close())

async function sqlStateOf(query: Promise<unknown>) {
  const error = await query.then(
    () => expect.unreachable('query should have been rejected'),
    (error: unknown) => error as { code?: string; cause?: { code?: string } },
  )
  return error.cause?.code ?? error.code
}

describe('getBudgetForMonth', () => {
  it('uses the latest budget effective on or before the month', async () => {
    await setBudget(db, {
      amount: '10000.00',
      effectiveFrom: '2026-11-01',
      userId,
      telegramUserMessageId: nextMessageId(),
    })
    await setBudget(db, {
      amount: '15000.00',
      effectiveFrom: '2027-01-01',
      userId,
      telegramUserMessageId: nextMessageId(),
    })

    expect(await getBudgetForMonth(db, '2026-10-01')).toBeNull()
    expect(await getBudgetForMonth(db, '2026-12-01')).toEqual({
      monthlyAmount: '10000.00',
      effectiveFrom: '2026-11-01',
    })
    expect((await getBudgetForMonth(db, '2027-01-01'))?.monthlyAmount).toBe('15000.00')
    expect((await getBudgetForMonth(db, '2027-03-01'))?.monthlyAmount).toBe('15000.00')
  })

  it('lets a second budget for the same month win without changing earlier months', async () => {
    await setBudget(db, {
      amount: '10000.00',
      effectiveFrom: '2026-11-01',
      userId,
      telegramUserMessageId: nextMessageId(),
    })
    await setBudget(db, {
      amount: '12000.00',
      effectiveFrom: '2026-12-01',
      userId,
      telegramUserMessageId: nextMessageId(),
    })
    await setBudget(db, {
      amount: '13000.00',
      effectiveFrom: '2026-12-01',
      userId,
      telegramUserMessageId: nextMessageId(),
    })

    expect((await getBudgetForMonth(db, '2026-11-01'))?.monthlyAmount).toBe('10000.00')
    expect((await getBudgetForMonth(db, '2026-12-01'))?.monthlyAmount).toBe('13000.00')
  })

  it('orders by effective month, not by when the budget was set', async () => {
    await setBudget(db, {
      amount: '15000.00',
      effectiveFrom: '2027-01-01',
      userId,
      telegramUserMessageId: nextMessageId(),
    })
    await setBudget(db, {
      amount: '10000.00',
      effectiveFrom: '2026-11-01',
      userId,
      telegramUserMessageId: nextMessageId(),
    })

    expect((await getBudgetForMonth(db, '2026-12-01'))?.monthlyAmount).toBe('10000.00')
    expect((await getBudgetForMonth(db, '2027-03-01'))?.monthlyAmount).toBe('15000.00')
  })

  it('returns null when no budget exists', async () => {
    expect(await getBudgetForMonth(db, '2026-12-01')).toBeNull()
  })
})

describe('setBudget', () => {
  it('stores a redelivered message once and returns what the first delivery stored', async () => {
    const telegramUserMessageId = nextMessageId()
    const first = await setBudget(db, {
      amount: '15000.00',
      effectiveFrom: '2027-01-01',
      userId,
      telegramUserMessageId,
    })
    const again = await setBudget(db, {
      amount: '16000.00',
      effectiveFrom: '2027-02-01',
      userId,
      telegramUserMessageId,
    })

    expect(first).toEqual({ monthlyAmount: '15000.00', effectiveFrom: '2027-01-01' })
    expect(again).toEqual(first)
    expect(await db.select().from(budgets)).toHaveLength(1)
  })
})

describe('budgets constraints', () => {
  it('rejects an effective date that is not the first day of a month', async () => {
    expect(
      await sqlStateOf(
        setBudget(db, {
          amount: '100.00',
          effectiveFrom: '2026-12-02',
          userId,
          telegramUserMessageId: nextMessageId(),
        }),
      ),
    ).toBe('23514')
  })

  it.each(['0.00', '-5.00'])('rejects the amount %s', async (amount) => {
    expect(
      await sqlStateOf(
        setBudget(db, {
          amount,
          effectiveFrom: '2026-12-01',
          userId,
          telegramUserMessageId: nextMessageId(),
        }),
      ),
    ).toBe('23514')
  })

  it('stores BRL and who set it', async () => {
    await setBudget(db, {
      amount: '100.00',
      effectiveFrom: '2026-12-01',
      userId,
      telegramUserMessageId: nextMessageId(),
    })

    const [row] = await db.select().from(budgets)
    expect(row).toMatchObject({ baseCurrency: 'BRL', createdBy: userId })
  })
})

describe('findNextBudget', () => {
  it('finds the earliest budget strictly after the month, the last set winning', async () => {
    const set = (amount: string, effectiveFrom: string) =>
      setBudget(db, { amount, effectiveFrom, userId, telegramUserMessageId: nextMessageId() })
    await set('10000.00', '2026-12-01')
    await set('12000.00', '2027-01-01')
    await set('13000.00', '2027-01-01')
    await set('9000.00', '2027-03-01')

    expect(await findNextBudget(db, '2026-12-01')).toEqual({
      monthlyAmount: '13000.00',
      effectiveFrom: '2027-01-01',
    })
    expect(await findNextBudget(db, '2027-03-01')).toBeNull()
  })
})
