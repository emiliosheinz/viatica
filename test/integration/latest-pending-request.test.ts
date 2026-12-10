import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import {
  createPendingRequest,
  findLatestPendingRequest,
  findPendingRequestsForMessage,
} from '../../src/db/pending-requests.ts'
import { pendingRequests, users } from '../../src/db/schema.ts'
import { parseEnv } from '../../src/env.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real Telegram ids, so cleanup never touches rows a running bot wrote.
const telegramUserIds = [9_000_000_411, 9_000_000_412]
const expiresAt = new Date('2026-12-09T12:10:00.000Z')
let userId: number
let otherUserId: number

const question = (telegramBotMessageId: number) => ({
  userId,
  type: 'confirm_delete' as const,
  originalMessage: 'apaga o café',
  originalSentAt: new Date('2026-12-09T12:00:00.000Z'),
  telegramBotMessageId,
  expiresAt,
})

beforeAll(() => runMigrations(DATABASE_URL))
beforeEach(async () => {
  const inserted = await db
    .insert(users)
    .values(telegramUserIds.map((telegramUserId) => ({ telegramUserId, name: 'Ana' })))
    .returning({ id: users.id })
  ;[userId, otherUserId] = inserted.map((user) => user.id) as [number, number]
  await createPendingRequest(db, question(9_000_000_511))
  await createPendingRequest(db, question(9_000_000_512))
  // Explicit creation times, so the order does not depend on the clock.
  for (const [telegramBotMessageId, createdAt] of [
    [9_000_000_511, '2026-12-09T12:00:00.000Z'],
    [9_000_000_512, '2026-12-09T12:01:00.000Z'],
  ] as const) {
    await db
      .update(pendingRequests)
      .set({ createdAt: new Date(createdAt) })
      .where(eq(pendingRequests.telegramBotMessageId, telegramBotMessageId))
  }
})
afterEach(async () => {
  // Deleting the users cascades to their pending requests.
  for (const telegramUserId of telegramUserIds) {
    await db.delete(users).where(eq(users.telegramUserId, telegramUserId))
  }
})
afterAll(() => database.close())

const at = new Date('2026-12-09T12:09:59.000Z')

describe('findLatestPendingRequest', () => {
  it("finds the user's newest open request of the type", async () => {
    const row = await findLatestPendingRequest(db, { userId, type: 'confirm_delete', at })

    expect(row?.telegramBotMessageId).toBe(9_000_000_512)
  })

  it('ignores expired requests, other types and other users', async () => {
    expect(
      await findLatestPendingRequest(db, { userId, type: 'confirm_delete', at: expiresAt }),
    ).toBeUndefined()
    expect(await findLatestPendingRequest(db, { userId, type: 'currency', at })).toBeUndefined()
    expect(
      await findLatestPendingRequest(db, { userId: otherUserId, type: 'confirm_delete', at }),
    ).toBeUndefined()
  })
})

describe('findPendingRequestsForMessage', () => {
  const originalSentAt = new Date('2026-12-09T12:00:00.000Z')

  beforeEach(async () => {
    await db.insert(pendingRequests).values([
      { ...question(9_000_000_521), type: 'currency' },
      { ...question(9_000_000_522), type: 'dates' },
      {
        ...question(9_000_000_523),
        type: 'currency',
        originalSentAt: new Date('2026-12-09T13:00:00.000Z'),
      },
      { ...question(9_000_000_524), type: 'currency', userId: otherUserId },
    ])
  })

  it("finds the user's open currency and dates questions about the message", async () => {
    const rows = await findPendingRequestsForMessage(db, { userId, originalSentAt, at })

    expect(rows.map((row) => row.telegramBotMessageId).sort()).toEqual([
      9_000_000_521, 9_000_000_522,
    ])
  })

  it('ignores expired questions', async () => {
    expect(
      await findPendingRequestsForMessage(db, { userId, originalSentAt, at: expiresAt }),
    ).toEqual([])
  })
})
