import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { createPendingRequest, findPendingRequest } from '../../src/db/pending-requests.ts'
import { users } from '../../src/db/schema.ts'
import { parseEnv } from '../../src/env.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real Telegram ids, so cleanup never touches rows a running bot wrote.
const telegramUserId = 9_000_000_412
const botMessageId = 9_000_000_512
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
    type: 'stay',
    originalMessage: 'passagem JP 1200 reais dia 15/01',
    originalSentAt: new Date('2026-12-10T15:00:00.000Z'),
    telegramBotMessageId: botMessageId,
    expiresAt: new Date('2026-12-10T15:10:00.000Z'),
    payload: { outbound: '2027-01-15' },
  })
})
afterEach(async () => {
  await db.delete(users).where(eq(users.telegramUserId, telegramUserId))
})
afterAll(() => database.close())

describe('a stay question', () => {
  it('is found as a stay request with the outbound day it was asked about', async () => {
    const request = await findPendingRequest(db, {
      telegramBotMessageId: botMessageId,
      userId,
      type: 'stay',
      at: new Date('2026-12-10T15:05:00.000Z'),
    })

    expect(request).toMatchObject({ type: 'stay', payload: { outbound: '2027-01-15' } })
  })

  it('is not found as a dates request', async () => {
    const request = await findPendingRequest(db, {
      telegramBotMessageId: botMessageId,
      userId,
      type: 'dates',
      at: new Date('2026-12-10T15:05:00.000Z'),
    })

    expect(request).toBeUndefined()
  })
})
