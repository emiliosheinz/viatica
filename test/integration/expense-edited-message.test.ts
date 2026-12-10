import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import { findExpensesByMessage, insertExpenses, updateExpense } from '../../src/db/expenses.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { expenses, users } from '../../src/db/schema.ts'
import { parseEnv } from '../../src/env.ts'
import { applyExpenseEdit, changesFromItem, editedFields } from '../../src/expenses/edit.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real Telegram ids, so cleanup never touches rows a running bot wrote.
const telegramUserId = 9_000_000_131
const messageId = 9_000_003_101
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
  await db.delete(users).where(eq(users.telegramUserId, telegramUserId))
})
afterAll(() => database.close())

describe('updating the expense of an edited message', () => {
  it('finds it by the user message id and persists the edit', async () => {
    await insertExpenses(db, [
      {
        userId,
        originalAmount: '15.00',
        originalCurrency: 'BRL',
        baseAmount: '15.00',
        exchangeRate: '1',
        conversionStatus: 'converted',
        category: 'food',
        description: 'almoço',
        purchasedAt: new Date('2026-12-09T15:00:00Z'),
        usageStart: '2026-12-09',
        usageEnd: '2026-12-09',
        telegramUserMessageId: messageId,
        itemIndex: 0,
      },
    ])
    const [expense] = await findExpensesByMessage(db, messageId)
    if (!expense) expect.unreachable('expense not found by its message')
    const item = {
      amount: 25,
      currency: 'BRL',
      category: 'food',
      description: 'almoço',
      date: null,
    } as const

    await applyExpenseEdit(
      {
        convert: async (amount) => ({ status: 'converted', baseAmount: amount, rate: 1 }),
        updateExpense: (id, changes) => updateExpense(db, id, changes),
      },
      expense,
      editedFields(expense, changesFromItem(expense, item, 'UTC'), 'UTC'),
    )

    const [stored] = await findExpensesByMessage(db, messageId)
    expect(stored).toMatchObject({ originalAmount: '25.00', baseAmount: '25.00' })
  })
})
