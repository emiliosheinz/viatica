import { inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { splits, users } from '../../src/db/schema.ts'
import { getSplitForMonth, setSplit } from '../../src/db/splits.ts'
import { parseEnv } from '../../src/env.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real Telegram ids, so cleanup never touches rows a running bot wrote.
const telegramUserIds = [9_000_000_801, 9_000_000_802]
let emilio: number
let duda: number
// Far above real message ids, so they never collide with rows a running bot wrote.
let messageId = 9_000_000_900
const nextMessageId = () => messageId++

beforeAll(() => runMigrations(DATABASE_URL))
beforeEach(async () => {
  const rows = await db
    .insert(users)
    .values([
      { telegramUserId: 9_000_000_801, name: 'Emilio' },
      { telegramUserId: 9_000_000_802, name: 'Duda' },
    ])
    .returning({ id: users.id })
  emilio = rows[0]?.id ?? expect.unreachable('user insert returned no row')
  duda = rows[1]?.id ?? expect.unreachable('user insert returned no row')
})
// Splits have no owner key to scope by, so this file owns the whole table while it runs.
afterEach(async () => {
  await db.delete(splits)
  await db.delete(users).where(inArray(users.telegramUserId, telegramUserIds))
})
afterAll(() => database.close())

const split = (
  emilioPercent: number,
  effectiveFrom: string,
  telegramUserMessageId = nextMessageId(),
) =>
  setSplit(db, {
    shares: [
      { userId: emilio, percent: emilioPercent },
      { userId: duda, percent: 100 - emilioPercent },
    ],
    effectiveFrom,
    userId: emilio,
    telegramUserMessageId,
  })

describe('getSplitForMonth', () => {
  it('uses the latest split effective on or before the month', async () => {
    await split(70, '2026-12-01')
    await split(60, '2027-01-01')

    expect(await getSplitForMonth(db, '2026-12-01')).toEqual({
      effectiveFrom: '2026-12-01',
      shares: [
        { userId: emilio, percent: 70 },
        { userId: duda, percent: 30 },
      ],
    })
    expect(await getSplitForMonth(db, '2027-01-01')).toEqual({
      effectiveFrom: '2027-01-01',
      shares: [
        { userId: emilio, percent: 60 },
        { userId: duda, percent: 40 },
      ],
    })
  })

  it('uses the split stored last among those of the same month', async () => {
    await split(70, '2026-12-01')
    await split(50, '2026-12-01')

    expect((await getSplitForMonth(db, '2026-12-01'))?.shares).toEqual([
      { userId: emilio, percent: 50 },
      { userId: duda, percent: 50 },
    ])
  })

  it('is null before any split starts', async () => {
    await split(70, '2026-12-01')

    expect(await getSplitForMonth(db, '2026-11-01')).toBeNull()
  })
})

describe('setSplit', () => {
  it('stores a redelivered message once and returns the first split', async () => {
    const message = nextMessageId()
    const first = await split(70, '2026-12-01', message)
    const again = await split(60, '2027-01-01', message)

    expect(again).toEqual(first)
    expect(await db.select().from(splits)).toHaveLength(2)
  })

  it('refuses shares that do not add up to 100', async () => {
    await expect(
      setSplit(db, {
        shares: [
          { userId: emilio, percent: 70 },
          { userId: duda, percent: 40 },
        ],
        effectiveFrom: '2026-12-01',
        userId: emilio,
        telegramUserMessageId: nextMessageId(),
      }),
    ).rejects.toThrow(RangeError)
    expect(await db.select().from(splits)).toHaveLength(0)
  })
})
