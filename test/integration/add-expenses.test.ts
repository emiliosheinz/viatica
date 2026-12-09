import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHandleMessage } from '../../src/bot/handle-message.ts'
import { createDb } from '../../src/db/client.ts'
import { findExpensesByMessage, insertExpenses, setBotMessageId } from '../../src/db/expenses.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { expenses, users } from '../../src/db/schema.ts'
import { parseEnv } from '../../src/env.ts'
import type { TelegramMessage } from '../../src/telegram/update.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real Telegram ids, so cleanup never touches rows a running bot wrote.
const telegramUserId = 9_000_000_103
const messageIds = [9_000_000_401, 9_000_000_402, 9_000_000_403]
const [m1, m2, m3] = messageIds as [number, number, number]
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

function message(messageId: number): TelegramMessage {
  return {
    updateId: 1,
    kind: 'message',
    messageId,
    chatId: -100,
    telegramUserId,
    text: 'gastei com almoco e taxi hoje',
    sentAt: new Date('2026-04-01T12:00:00.000Z'),
  }
}

function setup(sendMessage = vi.fn().mockResolvedValue({ messageId: 777 })) {
  const classify = vi.fn().mockResolvedValue({
    intent: 'ADD_EXPENSE',
    items: [
      { amount: 25, currency: 'EUR', category: 'food', description: 'almoco', date: null },
      { amount: 10, currency: 'USD', category: 'transport', description: 'taxi', date: null },
    ],
  })
  const convert = vi.fn().mockResolvedValue({ status: 'converted', baseAmount: 150, rate: 6 })
  const handle = createHandleMessage({
    classify,
    convert,
    sendMessage,
    getTimezone: async () => 'UTC',
    insertExpenses: (rows) => insertExpenses(db, rows),
    findExpensesByMessage: (id) => findExpensesByMessage(db, id),
    setBotMessageId: (ids, botId) => setBotMessageId(db, ids, botId),
    setTimezone: vi.fn(),
    setBudget: vi.fn(),
    createPendingRequest: vi.fn(),
    findPendingRequest: vi.fn(),
    deletePendingRequest: vi.fn(),
  })
  return { handle, classify, convert, sendMessage }
}

describe('createHandleMessage with the real expense repo', () => {
  it('stores a multi-item message as rows that share one reply', async () => {
    const { handle, sendMessage } = setup()

    await handle({ user: { id: userId }, message: message(m1) })

    const rows = await findExpensesByMessage(db, m1)
    expect(rows.map((row) => row.itemIndex).sort()).toEqual([0, 1])
    expect(rows.map((row) => row.telegramBotMessageId)).toEqual([777, 777])
    expect(sendMessage).toHaveBeenCalledTimes(1)
  })

  it('keeps rows after a failed send and replies once on redelivery without classifying', async () => {
    const failing = setup(vi.fn().mockRejectedValue(new Error('telegram down')))
    await expect(failing.handle({ user: { id: userId }, message: message(m2) })).rejects.toThrow(
      'telegram down',
    )
    const afterFailure = await findExpensesByMessage(db, m2)
    expect(afterFailure).toHaveLength(2)
    expect(afterFailure.every((row) => row.telegramBotMessageId === null)).toBe(true)

    const retry = setup()
    await retry.handle({ user: { id: userId }, message: message(m2) })

    expect(retry.classify).not.toHaveBeenCalled()
    expect(retry.convert).not.toHaveBeenCalled()
    expect(retry.sendMessage).toHaveBeenCalledTimes(1)
    const rows = await findExpensesByMessage(db, m2)
    expect(rows).toHaveLength(2)
    expect(rows.map((row) => row.telegramBotMessageId)).toEqual([777, 777])
  })

  it('does nothing when every row was already replied to', async () => {
    const first = setup()
    await first.handle({ user: { id: userId }, message: message(m3) })
    const snapshot = await findExpensesByMessage(db, m3)

    const replay = setup()
    await replay.handle({ user: { id: userId }, message: message(m3) })

    expect(replay.classify).not.toHaveBeenCalled()
    expect(replay.convert).not.toHaveBeenCalled()
    expect(replay.sendMessage).not.toHaveBeenCalled()
    expect(await findExpensesByMessage(db, m3)).toEqual(snapshot)
  })
})
