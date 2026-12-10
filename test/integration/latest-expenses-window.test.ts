import { inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import { findLatestExpenses, insertExpenses, type NewExpense } from '../../src/db/expenses.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { expenses, users } from '../../src/db/schema.ts'
import { parseEnv } from '../../src/env.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real Telegram ids, so cleanup never touches rows a running bot wrote.
const telegramUserId = 9_000_000_135
const messageIds = Array.from({ length: 3 }, (_, i) => 9_000_003_401 + i)
let ana: number

beforeAll(() => runMigrations(DATABASE_URL))
beforeEach(async () => {
  const [created] = await db
    .insert(users)
    .values({ telegramUserId, name: 'user' })
    .returning({ id: users.id })
  ana = created?.id ?? expect.unreachable('user insert returned no row')
})
afterEach(async () => {
  await db.delete(expenses).where(inArray(expenses.telegramUserMessageId, messageIds))
  await db.delete(users).where(inArray(users.telegramUserId, [telegramUserId]))
})
afterAll(() => database.close())

function expense(messageId: number, description: string, createdAt: Date) {
  return {
    userId: ana,
    originalAmount: '10.00',
    originalCurrency: 'BRL',
    baseAmount: '10.00',
    exchangeRate: '1',
    conversionStatus: 'converted',
    category: 'food',
    description,
    purchasedAt: createdAt,
    usageStart: '2026-12-09',
    usageEnd: '2026-12-09',
    telegramUserMessageId: messageId,
    itemIndex: 0,
    createdAt,
  } satisfies NewExpense
}

describe('findLatestExpenses window', () => {
  it('skips expenses created before since', async () => {
    const since = new Date('2026-11-10T00:00:00Z')
    await insertExpenses(db, [
      expense(messageIds[0] as number, 'old', new Date('2026-11-09T23:59:00Z')),
      expense(messageIds[1] as number, 'edge', new Date('2026-11-10T00:00:00Z')),
      expense(messageIds[2] as number, 'new', new Date('2026-12-09T10:00:00Z')),
    ])

    const found = await findLatestExpenses(db, ana, 100, since)

    expect(found.map((row) => row.description)).toEqual(['new', 'edge'])
  })
})
