import { count, inArray, sql } from 'drizzle-orm'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { users } from '../../src/db/schema.ts'
import { findUserByTelegramId } from '../../src/db/users.ts'
import { parseEnv } from '../../src/env.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far from real Telegram ids, so cleanup never touches seeded rows.
const telegramIds = [9_000_000_001, 9_000_000_002, 5_000_000_000]

beforeAll(() => runMigrations(DATABASE_URL))
afterEach(() => db.delete(users).where(inArray(users.telegramUserId, telegramIds)))
afterAll(() => database.close())

async function sqlStateOf(query: Promise<unknown>) {
  const error = await query.then(
    () => expect.unreachable('query should have been rejected'),
    (error: unknown) => error as { code?: string; cause?: { code?: string } },
  )
  return error.cause?.code ?? error.code
}

async function countUsers() {
  const [row] = await db.select({ total: count() }).from(users)
  return row?.total
}

describe('users migration', () => {
  it('creates the users table on an empty database', async () => {
    const admin = postgres(DATABASE_URL, { max: 1, onnotice: () => {} })
    const name = `viatica_migrate_${process.pid}_${Date.now()}`
    const url = new URL(DATABASE_URL)
    url.pathname = `/${name}`
    await admin.unsafe(`create database "${name}"`)
    const fresh = postgres(url.toString(), { max: 1 })
    try {
      await runMigrations(url.toString())

      const columns = await fresh`
        select column_name, data_type, is_nullable, is_identity, column_default
        from information_schema.columns
        where table_schema = 'public' and table_name = 'users'
        order by ordinal_position`
      const primaryKey = await fresh`
        select kcu.column_name
        from information_schema.table_constraints tc
        join information_schema.key_column_usage kcu using (constraint_schema, constraint_name)
        where tc.table_schema = 'public' and tc.table_name = 'users'
          and tc.constraint_type = 'PRIMARY KEY'`

      expect(columns.map((column) => ({ ...column }))).toEqual([
        {
          column_name: 'id',
          data_type: 'integer',
          is_nullable: 'NO',
          is_identity: 'YES',
          column_default: null,
        },
        {
          column_name: 'telegram_user_id',
          data_type: 'bigint',
          is_nullable: 'NO',
          is_identity: 'NO',
          column_default: null,
        },
        {
          column_name: 'name',
          data_type: 'text',
          is_nullable: 'NO',
          is_identity: 'NO',
          column_default: null,
        },
        {
          column_name: 'created_at',
          data_type: 'timestamp with time zone',
          is_nullable: 'YES',
          is_identity: 'NO',
          column_default: 'now()',
        },
      ])
      expect(primaryKey.map((row) => row.column_name)).toEqual(['id'])
    } finally {
      await fresh.end()
      await admin.unsafe(`drop database if exists "${name}" with (force)`)
      await admin.end()
    }
  })
})

describe('users table', () => {
  it('rejects a second user with the same Telegram id', async () => {
    await db.insert(users).values({ telegramUserId: 9_000_000_001, name: 'Ana' })

    const state = await sqlStateOf(
      db.insert(users).values({ telegramUserId: 9_000_000_001, name: 'Bia' }),
    )

    expect(state).toBe('23505')
    const rows = await db
      .select()
      .from(users)
      .where(inArray(users.telegramUserId, [9_000_000_001]))
    expect(rows.map((row) => row.name)).toEqual(['Ana'])
  })

  it('rejects a user without a Telegram id', async () => {
    const before = await countUsers()

    const state = await sqlStateOf(
      db.execute(sql`insert into users (telegram_user_id, name) values (null, 'Ana')`),
    )

    expect(state).toBe('23502')
    expect(await countUsers()).toBe(before)
  })

  it('rejects a user without a name', async () => {
    const before = await countUsers()

    const state = await sqlStateOf(
      db.execute(sql`insert into users (telegram_user_id, name) values (9000000001, null)`),
    )

    expect(state).toBe('23502')
    expect(await countUsers()).toBe(before)
  })

  it('generates a distinct id and the creation time for each user', async () => {
    const [first, second] = await db
      .insert(users)
      .values([
        { telegramUserId: 9_000_000_001, name: 'Ana' },
        { telegramUserId: 9_000_000_002, name: 'Bia' },
      ])
      .returning()
    const [clock] = await db.execute<{ now: string }>(sql`select now()::text as now`)

    expect(Number.isInteger(first?.id) && (first?.id ?? 0) > 0).toBe(true)
    expect(Number.isInteger(second?.id) && (second?.id ?? 0) > 0).toBe(true)
    expect(second?.id).not.toBe(first?.id)
    const now = new Date(clock?.now ?? '').getTime()
    for (const user of [first, second]) {
      expect(Math.abs(now - (user?.createdAt?.getTime() ?? 0))).toBeLessThan(60_000)
    }
  })

  it('stores a Telegram id above 2^32 without loss', async () => {
    await db.insert(users).values({ telegramUserId: 5_000_000_000, name: 'Ana' })

    const rows = await db
      .select({ telegramUserId: users.telegramUserId })
      .from(users)
      .where(inArray(users.telegramUserId, [5_000_000_000]))

    expect(rows).toEqual([{ telegramUserId: 5_000_000_000 }])
    expect(typeof rows[0]?.telegramUserId).toBe('number')
  })
})

describe('findUserByTelegramId', () => {
  it('returns the id and name of a known user', async () => {
    const [inserted] = await db
      .insert(users)
      .values({ telegramUserId: 9_000_000_001, name: 'Ana' })
      .returning({ id: users.id })

    expect(await findUserByTelegramId(db, 9_000_000_001)).toEqual({ id: inserted?.id, name: 'Ana' })
  })

  it('returns undefined for a Telegram id no user has', async () => {
    await db.insert(users).values({ telegramUserId: 9_000_000_001, name: 'Ana' })

    expect(await findUserByTelegramId(db, 9_000_000_002)).toBeUndefined()
  })

  it('finds a user whose Telegram id is above 2^32', async () => {
    const [inserted] = await db
      .insert(users)
      .values({ telegramUserId: 5_000_000_000, name: 'Bia' })
      .returning({ id: users.id })

    expect(await findUserByTelegramId(db, 5_000_000_000)).toEqual({ id: inserted?.id, name: 'Bia' })
  })
})
