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
const telegramUserId = 9_000_000_411
const botMessageId = 9_000_000_511
const expiresAt = new Date('2026-12-09T12:10:00.000Z')
let userId: number

beforeAll(() => runMigrations(DATABASE_URL))
beforeEach(async () => {
  const [user] = await db
    .insert(users)
    .values({ telegramUserId, name: 'Ana' })
    .returning({ id: users.id })
  userId = (user as { id: number }).id
  await createPendingRequest(db, {
    userId,
    type: 'dates',
    originalMessage: 'Airbnb abril 3000 reais',
    originalSentAt: new Date('2026-12-09T12:00:00.000Z'),
    telegramBotMessageId: botMessageId,
    expiresAt,
  })
})
afterEach(async () => {
  await db.delete(users).where(eq(users.telegramUserId, telegramUserId))
})
afterAll(() => database.close())

const query = (overrides: Partial<Parameters<typeof findPendingRequest>[1]> = {}) =>
  findPendingRequest(db, {
    telegramBotMessageId: botMessageId,
    userId,
    type: 'dates',
    at: new Date('2026-12-09T12:09:59.000Z'),
    ...overrides,
  })

describe('a dates question', () => {
  it('is found as a dates request within its window', async () => {
    expect(await query()).toMatchObject({
      userId,
      type: 'dates',
      originalMessage: 'Airbnb abril 3000 reais',
      expiresAt,
    })
  })

  it('is not found after it expired or as a currency request', async () => {
    expect(await query({ at: expiresAt })).toBeUndefined()
    expect(await query({ type: 'currency' })).toBeUndefined()
  })

  it('is closed by deleting it', async () => {
    await deletePendingRequest(db, { telegramBotMessageId: botMessageId, userId })

    const left = await db
      .select()
      .from(pendingRequests)
      .where(eq(pendingRequests.telegramBotMessageId, botMessageId))
    expect(left).toEqual([])
  })
})
