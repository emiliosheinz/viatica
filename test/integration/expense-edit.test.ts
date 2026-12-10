import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import { findRate, saveRates } from '../../src/db/exchange-rates.ts'
import {
  findExpensesByBotMessage,
  insertExpenses,
  type NewExpense,
  setBotMessageId,
  updateExpense,
} from '../../src/db/expenses.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { exchangeRates, expenses, users } from '../../src/db/schema.ts'
import { parseEnv } from '../../src/env.ts'
import { applyExpenseEdit, editedFields } from '../../src/expenses/edit.ts'
import { convertToBrl } from '../../src/fx/convert.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real Telegram ids, so cleanup never touches rows a running bot wrote.
const telegramUserId = 9_000_000_129
const otherTelegramUserId = 9_000_000_130
const messageIds = [9_000_002_901, 9_000_002_902]
const [m1, m2] = messageIds as [number, number]
const botMessageId = 9_000_002_950
// A day no other test saves rates for.
const rateDay = '2019-03-05'
let userId: number

beforeAll(() => runMigrations(DATABASE_URL))
beforeEach(async () => {
  const [user] = await db
    .insert(users)
    .values({ telegramUserId, name: 'Ana' })
    .returning({ id: users.id })
  userId = user?.id ?? expect.unreachable('user insert returned no row')
  await saveRates(db, [{ date: rateDay, currency: 'EUR', rateToBrl: 6 }])
})
afterEach(async () => {
  await db.delete(expenses).where(inArray(expenses.telegramUserMessageId, messageIds))
  await db.delete(users).where(inArray(users.telegramUserId, [telegramUserId, otherTelegramUserId]))
  await db.delete(exchangeRates).where(eq(exchangeRates.date, rateDay))
})
afterAll(() => database.close())

const convert = (amount: number, currency: string, day: string) =>
  convertToBrl(
    {
      findRate: (c, d) => findRate(db, c, d),
      saveRates: () => expect.unreachable('rate is saved'),
      fetchRates: () => expect.unreachable('rate is saved'),
    },
    amount,
    currency,
    day,
  )

async function stored(messageId: number, overrides: Partial<NewExpense> = {}) {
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
      purchasedAt: new Date(`${rateDay}T15:00:00Z`),
      usageStart: rateDay,
      usageEnd: rateDay,
      telegramUserMessageId: messageId,
      itemIndex: 0,
      ...overrides,
    },
  ])
  const expense = row ?? expect.unreachable('insert returned no row')
  await setBotMessageId(db, [expense.id], botMessageId)
  return { ...expense, telegramBotMessageId: botMessageId }
}

const deps = {
  convert,
  updateExpense: (id: number, changes: object) => updateExpense(db, id, changes),
}

describe('applyExpenseEdit', () => {
  it('reconverts with the saved rate of the purchase day and stamps updated_at', async () => {
    const expense = await stored(m1)

    const edited = await applyExpenseEdit(
      deps,
      expense,
      editedFields(expense, { amount: 20, currency: 'EUR' }, 'UTC'),
    )

    expect(edited).toMatchObject({
      originalAmount: '20.00',
      originalCurrency: 'EUR',
      baseAmount: '120.00',
      exchangeRate: '6.00000000',
      conversionStatus: 'converted',
    })
    expect(edited?.updatedAt.getTime()).toBeGreaterThan(expense.updatedAt.getTime())
  })

  it('moves the expense to the payer the edit names', async () => {
    const expense = await stored(m1)
    const [other] = await db
      .insert(users)
      .values({ telegramUserId: otherTelegramUserId, name: 'Bia' })
      .returning({ id: users.id })
    const payerId = other?.id ?? expect.unreachable('user insert returned no row')

    await applyExpenseEdit(deps, expense, editedFields(expense, {}, 'UTC', payerId))

    const [row] = await db.select().from(expenses).where(eq(expenses.id, expense.id))
    expect(row?.userId).toBe(payerId)
  })

  it('leaves a soft-deleted expense untouched', async () => {
    const expense = await stored(m2, { deletedAt: new Date() })

    const edited = await applyExpenseEdit(
      deps,
      expense,
      editedFields(expense, { amount: 20 }, 'UTC'),
    )

    expect(edited).toBeUndefined()
    const [row] = await db.select().from(expenses).where(eq(expenses.id, expense.id))
    expect(row?.originalAmount).toBe('15.00')
  })
})

describe('findExpensesByBotMessage', () => {
  it('returns only the live expenses the bot message confirmed', async () => {
    const live = await stored(m1)
    await stored(m2, { deletedAt: new Date() })

    const found = await findExpensesByBotMessage(db, botMessageId)

    expect(found.map((row) => row.id)).toEqual([live.id])
  })
})
