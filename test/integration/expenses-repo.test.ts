import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import {
  findExpensesByMessage,
  insertExpenses,
  type NewExpense,
  setBotMessageId,
} from '../../src/db/expenses.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { expenses, users } from '../../src/db/schema.ts'
import { parseEnv } from '../../src/env.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real Telegram ids, so cleanup never touches rows a running bot wrote.
const telegramUserId = 9_000_000_102
const messageIds = [9_000_000_301, 9_000_000_302, 9_000_000_303, 9_000_000_304, 9_000_000_305]
const [m1, m2, m3, m4, m5] = messageIds as [number, number, number, number, number]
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
  await db.delete(expenses).where(inArray(expenses.telegramUserMessageId, messageIds))
  await db.delete(users).where(eq(users.telegramUserId, telegramUserId))
})
afterAll(() => database.close())

function expense(messageId: number, itemIndex: number, overrides: Partial<NewExpense> = {}) {
  return {
    userId,
    originalAmount: '25.00',
    originalCurrency: 'EUR',
    conversionStatus: 'pending',
    category: 'food',
    description: 'lunch',
    purchasedAt: new Date('2026-04-01T12:00:00.000Z'),
    usageStart: '2026-04-01',
    usageEnd: '2026-04-01',
    telegramUserMessageId: messageId,
    itemIndex,
    ...overrides,
  } satisfies NewExpense
}

describe('insertExpenses', () => {
  it('inserts all rows of a message and returns them with generated ids', async () => {
    const inserted = await insertExpenses(db, [expense(m1, 0), expense(m1, 1)])

    expect(inserted).toHaveLength(2)
    expect(inserted.map((row) => row.itemIndex).sort()).toEqual([0, 1])
    expect(inserted.every((row) => Number.isInteger(row.id))).toBe(true)
    expect(inserted.every((row) => row.telegramBotMessageId === null)).toBe(true)
  })

  it('rolls back every row of a message when a later row violates a constraint', async () => {
    const bad = expense(m2, 1, { usageStart: '2026-04-02', usageEnd: '2026-04-01' })

    await expect(insertExpenses(db, [expense(m2, 0), bad])).rejects.toThrow()

    expect(await findExpensesByMessage(db, m2)).toEqual([])
  })

  it('leaves the stored rows untouched and inserts nothing when the same message is inserted again', async () => {
    await insertExpenses(db, [expense(m3, 0)])

    const before = await findExpensesByMessage(db, m3)
    const again = await insertExpenses(db, [expense(m3, 0, { description: 'dinner' })])

    expect(again).toEqual([])
    const stored = await findExpensesByMessage(db, m3)
    expect(stored).toHaveLength(1)
    expect(stored[0]?.description).toBe('lunch')
    expect(stored).toEqual(before)
  })

  it('stores numeric amounts that compare equal numerically', async () => {
    const [row] = await insertExpenses(db, [
      expense(m5, 0, {
        conversionStatus: 'converted',
        baseAmount: '156.25',
        exchangeRate: '6.25',
      }),
    ])

    expect(Number(row?.exchangeRate)).toBe(6.25)
    expect(Number(row?.baseAmount)).toBe(156.25)
  })
})

describe('findExpensesByMessage', () => {
  it('finds all stored rows of a message (replied and unreplied) and none for an unknown message', async () => {
    const inserted = await insertExpenses(db, [expense(m4, 0), expense(m4, 1)])
    const first = inserted.find((row) => row.itemIndex === 0)
    await setBotMessageId(db, first ? [first.id] : [], 777)

    const found = await findExpensesByMessage(db, m4)

    expect(found.map((row) => [row.itemIndex, row.telegramBotMessageId]).sort()).toEqual([
      [0, 777],
      [1, null],
    ])
    expect(await findExpensesByMessage(db, 9_000_000_399)).toEqual([])
  })
})

describe('setBotMessageId', () => {
  it('sets the bot message id on every given row and a reload shows it on all rows', async () => {
    const inserted = await insertExpenses(db, [expense(m1, 0), expense(m1, 1)])

    await setBotMessageId(
      db,
      inserted.map((row) => row.id),
      888,
    )

    const reloaded = await findExpensesByMessage(db, m1)
    expect(reloaded).toHaveLength(2)
    expect(reloaded.every((row) => row.telegramBotMessageId === 888)).toBe(true)
  })
})
