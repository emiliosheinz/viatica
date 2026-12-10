import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import { insertExpenses, updateExpense } from '../../src/db/expenses.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { expenses, users } from '../../src/db/schema.ts'
import { parseEnv } from '../../src/env.ts'
import { applyExpenseEdit, editedFields } from '../../src/expenses/edit.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real Telegram ids, so cleanup never touches rows a running bot wrote.
const telegramUserId = 9_000_000_130
const messageId = 9_000_003_001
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

describe('correcting an expense in reais', () => {
  it('persists the reais charged and the effective rate, keeping the original amount', async () => {
    const [row] = await insertExpenses(db, [
      {
        userId,
        originalAmount: '25.00',
        originalCurrency: 'EUR',
        baseAmount: '150.00',
        exchangeRate: '6',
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
    const expense = row ?? expect.unreachable('insert returned no row')

    await applyExpenseEdit(
      {
        convert: () => expect.unreachable('a reais correction does not reconvert'),
        updateExpense: (id, changes) => updateExpense(db, id, changes),
      },
      expense,
      editedFields(expense, { correctedBrlAmount: 132 }, 'UTC'),
      132,
    )

    const [stored] = await db.select().from(expenses).where(eq(expenses.id, expense.id))
    expect(stored).toMatchObject({
      originalAmount: '25.00',
      originalCurrency: 'EUR',
      baseAmount: '132.00',
      exchangeRate: '5.28000000',
      conversionStatus: 'converted',
    })
  })
})
