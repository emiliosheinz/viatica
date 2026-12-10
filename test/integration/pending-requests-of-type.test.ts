import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import {
  createPendingRequest,
  expirePendingRequestsOfType,
  findAnyPendingRequest,
  findLatestPendingRequest,
  findPendingRequest,
} from '../../src/db/pending-requests.ts'
import { users } from '../../src/db/schema.ts'
import { parseEnv } from '../../src/env.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real Telegram ids, so cleanup never touches rows a running bot wrote.
const telegramUserIds = [9_000_000_421, 9_000_000_422]
const expiresAt = new Date('2026-12-09T12:10:00.000Z')
const at = new Date('2026-12-09T12:05:00.000Z')
let userId: number
let otherUserId: number

const request = (
  owner: number,
  type: 'confirm_delete' | 'currency',
  telegramBotMessageId: number,
) => ({
  userId: owner,
  type,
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
})
afterEach(async () => {
  // Deleting the users cascades to their pending requests.
  for (const telegramUserId of telegramUserIds) {
    await db.delete(users).where(eq(users.telegramUserId, telegramUserId))
  }
})
afterAll(() => database.close())

describe('expirePendingRequestsOfType', () => {
  it("expires only the user's requests of that type", async () => {
    await createPendingRequest(db, request(userId, 'confirm_delete', 9_000_000_521))
    await createPendingRequest(db, request(userId, 'confirm_delete', 9_000_000_522))
    await createPendingRequest(db, request(userId, 'currency', 9_000_000_523))
    await createPendingRequest(db, request(otherUserId, 'confirm_delete', 9_000_000_524))

    await expirePendingRequestsOfType(db, { userId, type: 'confirm_delete', at })

    expect(
      await findLatestPendingRequest(db, { userId, type: 'confirm_delete', at }),
    ).toBeUndefined()
    expect((await findLatestPendingRequest(db, { userId, type: 'currency', at }))?.type).toBe(
      'currency',
    )
    expect(
      (await findLatestPendingRequest(db, { userId: otherUserId, type: 'confirm_delete', at }))
        ?.telegramBotMessageId,
    ).toBe(9_000_000_524)
  })

  it('keeps an expired request findable by its bot message', async () => {
    await createPendingRequest(db, request(userId, 'confirm_delete', 9_000_000_525))

    await expirePendingRequestsOfType(db, { userId, type: 'confirm_delete', at })

    const expired = await findAnyPendingRequest(db, { userId, telegramBotMessageId: 9_000_000_525 })
    expect(expired?.expiresAt).toEqual(at)
  })
})

describe('findLatestPendingRequest without a type', () => {
  it('finds the newest open request of any type', async () => {
    await createPendingRequest(db, request(userId, 'confirm_delete', 9_000_000_531))
    await new Promise((resolve) => setTimeout(resolve, 20))
    await createPendingRequest(db, request(userId, 'currency', 9_000_000_532))

    const row = await findLatestPendingRequest(db, { userId, at })

    expect(row?.telegramBotMessageId).toBe(9_000_000_532)
  })
})

describe('findAnyPendingRequest', () => {
  it('finds the request of the bot message even when it has expired, only for its owner', async () => {
    await createPendingRequest(db, request(userId, 'currency', 9_000_000_541))

    expect(
      (await findAnyPendingRequest(db, { userId, telegramBotMessageId: 9_000_000_541 }))?.type,
    ).toBe('currency')
    expect(
      await findAnyPendingRequest(db, { userId: otherUserId, telegramBotMessageId: 9_000_000_541 }),
    ).toBeUndefined()
    expect(
      await findPendingRequest(db, {
        userId,
        type: 'currency',
        telegramBotMessageId: 9_000_000_541,
        at: new Date(expiresAt.getTime() + 1),
      }),
    ).toBeUndefined()
  })
})
