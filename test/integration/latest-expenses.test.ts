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
const telegramUserIds = [9_000_000_133, 9_000_000_134]
const messageIds = Array.from({ length: 14 }, (_, i) => 9_000_003_301 + i)
let ana: number
let bia: number

beforeAll(() => runMigrations(DATABASE_URL))
beforeEach(async () => {
  const created = await db
    .insert(users)
    .values(telegramUserIds.map((telegramUserId, i) => ({ telegramUserId, name: `user ${i}` })))
    .returning({ id: users.id })
  ana = created[0]?.id ?? expect.unreachable('user insert returned no row')
  bia = created[1]?.id ?? expect.unreachable('user insert returned no row')
})
afterEach(async () => {
  await db.delete(expenses).where(inArray(expenses.telegramUserMessageId, messageIds))
  await db.delete(users).where(inArray(users.telegramUserId, telegramUserIds))
})
afterAll(() => database.close())

function expense(
  userId: number,
  messageId: number,
  minute: number,
  overrides: Partial<NewExpense> = {},
) {
  return {
    userId,
    originalAmount: '10.00',
    originalCurrency: 'BRL',
    baseAmount: '10.00',
    exchangeRate: '1',
    conversionStatus: 'converted',
    category: 'food',
    description: `item ${minute}`,
    purchasedAt: new Date('2026-12-09T15:00:00Z'),
    usageStart: '2026-12-09',
    usageEnd: '2026-12-09',
    telegramUserMessageId: messageId,
    itemIndex: 0,
    createdAt: new Date(Date.UTC(2026, 11, 9, 15, minute)),
    ...overrides,
  } satisfies NewExpense
}

describe('findLatestExpenses', () => {
  it("returns only the author's live expenses, newest first, up to the limit", async () => {
    const own = messageIds.slice(0, 12).map((id, minute) => expense(ana, id, minute))
    await insertExpenses(db, [
      ...own,
      expense(ana, messageIds[12] as number, 59, { deletedAt: new Date() }),
      expense(bia, messageIds[13] as number, 58),
    ])

    const latest = await findLatestExpenses(db, ana, 10)

    expect(latest.map((row) => row.description)).toEqual(
      Array.from({ length: 10 }, (_, i) => `item ${11 - i}`),
    )
  })
})
