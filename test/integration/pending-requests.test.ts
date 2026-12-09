import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import {
  createPendingRequest,
  deletePendingRequest,
  findPendingRequest,
} from '../../src/db/pending-requests.ts'
import { pendingRequests, users } from '../../src/db/schema.ts'
import { parseEnv } from '../../src/env.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real Telegram ids, so cleanup never touches rows a running bot wrote.
const telegramUserIds = [9_000_000_401, 9_000_000_402]
const botMessageId = 9_000_000_501
const expiresAt = new Date('2026-12-09T12:10:00.000Z')
let userId: number
let otherUserId: number

beforeAll(() => runMigrations(DATABASE_URL))
beforeEach(async () => {
  const inserted = await db
    .insert(users)
    .values(telegramUserIds.map((telegramUserId) => ({ telegramUserId, name: 'Ana' })))
    .returning({ id: users.id })
  ;[userId, otherUserId] = inserted.map((user) => user.id) as [number, number]
  await createPendingRequest(db, {
    userId,
    type: 'currency',
    originalMessage: 'lunch 30',
    originalSentAt: new Date('2026-12-09T12:00:00.000Z'),
    telegramBotMessageId: botMessageId,
    expiresAt,
  })
})
afterEach(async () => {
  // Deleting the users cascades to their pending requests.
  for (const telegramUserId of telegramUserIds) {
    await db.delete(users).where(eq(users.telegramUserId, telegramUserId))
  }
})
afterAll(() => database.close())

const query = (overrides: Partial<Parameters<typeof findPendingRequest>[1]> = {}) =>
  findPendingRequest(db, {
    telegramBotMessageId: botMessageId,
    userId,
    type: 'currency',
    at: new Date('2026-12-09T12:09:59.000Z'),
    ...overrides,
  })

describe('findPendingRequest', () => {
  it('finds the request before it expires', async () => {
    const row = await query()

    expect(row).toMatchObject({ userId, originalMessage: 'lunch 30', expiresAt })
  })

  it('ignores the request once it expired', async () => {
    expect(await query({ at: expiresAt })).toBeUndefined()
  })

  it('ignores another user, another type and another bot message', async () => {
    expect(await query({ userId: otherUserId })).toBeUndefined()
    expect(await query({ type: 'dates' })).toBeUndefined()
    expect(await query({ telegramBotMessageId: botMessageId + 1 })).toBeUndefined()
  })
})

describe('deletePendingRequest', () => {
  it("removes the user's request for the bot message, even after it expired", async () => {
    await deletePendingRequest(db, { telegramBotMessageId: botMessageId, userId: otherUserId })
    expect(await query()).toBeDefined()

    await deletePendingRequest(db, { telegramBotMessageId: botMessageId, userId })

    const left = await db
      .select()
      .from(pendingRequests)
      .where(eq(pendingRequests.telegramBotMessageId, botMessageId))
    expect(left).toEqual([])
  })
})

describe('pending_requests', () => {
  it('rejects a second request for the same bot message', async () => {
    await expect(
      createPendingRequest(db, {
        userId,
        type: 'currency',
        originalMessage: 'dinner 40',
        originalSentAt: new Date('2026-12-09T12:00:00.000Z'),
        telegramBotMessageId: botMessageId,
        expiresAt,
      }),
    ).rejects.toThrow()
  })
})
