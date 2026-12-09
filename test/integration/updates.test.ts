import { inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { processedUpdates } from '../../src/db/schema.ts'
import { claimUpdate, releaseUpdate } from '../../src/db/updates.ts'
import { parseEnv } from '../../src/env.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real update ids, so cleanup never touches rows a running bot wrote.
const updateIds = [9_000_000_001, 9_000_000_002]

beforeAll(() => runMigrations(DATABASE_URL))
afterEach(() => db.delete(processedUpdates).where(inArray(processedUpdates.updateId, updateIds)))
afterAll(() => database.close())

describe('claimUpdate', () => {
  it('claims an update once', async () => {
    expect(await claimUpdate(db, 9_000_000_001)).toBe(true)
    expect(await claimUpdate(db, 9_000_000_001)).toBe(false)
  })

  it('claims different updates independently', async () => {
    expect(await claimUpdate(db, 9_000_000_001)).toBe(true)
    expect(await claimUpdate(db, 9_000_000_002)).toBe(true)
  })

  it('gives exactly one of two concurrent claims for the same update', async () => {
    const results = await Promise.all([
      claimUpdate(db, 9_000_000_001),
      claimUpdate(db, 9_000_000_001),
    ])

    expect(results.sort()).toEqual([false, true])
  })

  it('records when the update was claimed', async () => {
    const before = Date.now()
    await claimUpdate(db, 9_000_000_001)

    const [row] = await db
      .select()
      .from(processedUpdates)
      .where(inArray(processedUpdates.updateId, [9_000_000_001]))

    expect(row?.updateId).toBe(9_000_000_001)
    expect(Math.abs((row?.processedAt.getTime() ?? 0) - before)).toBeLessThan(60_000)
  })
})

describe('releaseUpdate', () => {
  it('lets a released update be claimed again', async () => {
    await claimUpdate(db, 9_000_000_001)

    await releaseUpdate(db, 9_000_000_001)

    expect(await claimUpdate(db, 9_000_000_001)).toBe(true)
  })

  it('leaves other claims in place', async () => {
    await claimUpdate(db, 9_000_000_001)
    await claimUpdate(db, 9_000_000_002)

    await releaseUpdate(db, 9_000_000_001)

    expect(await claimUpdate(db, 9_000_000_002)).toBe(false)
  })
})
