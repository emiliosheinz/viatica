import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import { findMonthExpenses, insertExpenses, softDeleteExpenses } from '../../src/db/expenses.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { createPendingRequest, findPendingRequest } from '../../src/db/pending-requests.ts'
import { expenses, pendingRequests, users } from '../../src/db/schema.ts'
import { parseEnv } from '../../src/env.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real Telegram ids, so cleanup never touches rows a running bot wrote.
const telegramUserId = 9_000_000_132
const messageId = 9_000_003_201
const questionId = 9_000_003_250
// A month no other test stores expenses in.
const day = '2019-07-10'
let userId: number

beforeAll(() => runMigrations(DATABASE_URL))
beforeEach(async () => {
  const [user] = await db
    .insert(users)
    .values({ telegramUserId, name: 'Ana' })
    .returning({ id: users.id })
  userId = user?.id ?? expect.unreachable('user insert returned no row')
})
afterEach(async () => {
  await db.delete(expenses).where(eq(expenses.telegramUserMessageId, messageId))
  await db.delete(pendingRequests).where(eq(pendingRequests.telegramBotMessageId, questionId))
  await db.delete(users).where(eq(users.telegramUserId, telegramUserId))
})
afterAll(() => database.close())

describe('soft-deleting an expense', () => {
  it('drops it from the month the balance is computed from and keeps the row', async () => {
    const [row] = await insertExpenses(db, [
      {
        userId,
        originalAmount: '15.00',
        originalCurrency: 'BRL',
        baseAmount: '15.00',
        exchangeRate: '1',
        conversionStatus: 'converted',
        category: 'food',
        description: 'almoço',
        purchasedAt: new Date(`${day}T15:00:00Z`),
        usageStart: day,
        usageEnd: day,
        telegramUserMessageId: messageId,
        itemIndex: 0,
      },
    ])
    const id = row?.id ?? expect.unreachable('insert returned no row')
    expect(await findMonthExpenses(db, '2019-07-01', '2019-07-31')).toHaveLength(1)

    await softDeleteExpenses(db, [id])
    await softDeleteExpenses(db, [id])

    expect(await findMonthExpenses(db, '2019-07-01', '2019-07-31')).toEqual([])
    const [stored] = await db.select().from(expenses).where(eq(expenses.id, id))
    expect(stored?.deletedAt).toBeInstanceOf(Date)
  })
})

describe('confirm_delete requests', () => {
  it('store and return their payload', async () => {
    const at = new Date('2026-12-09T15:00:00Z')
    await createPendingRequest(db, {
      userId,
      type: 'confirm_delete',
      originalMessage: 'apaga isso',
      originalSentAt: at,
      telegramBotMessageId: questionId,
      expiresAt: new Date(at.getTime() + 10 * 60 * 1000),
      payload: { expenseIds: [1, 2] },
    })

    const found = await findPendingRequest(db, {
      telegramBotMessageId: questionId,
      userId,
      type: 'confirm_delete',
      at,
    })

    expect(found?.payload).toEqual({ expenseIds: [1, 2] })
  })
})
