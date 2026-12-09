import { count, eq, sql } from 'drizzle-orm'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { settings, users } from '../../src/db/schema.ts'
import { getTimezone, setTimezone } from '../../src/db/settings.ts'
import { parseEnv } from '../../src/env.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real Telegram ids, so cleanup never touches rows a running bot wrote.
const telegramUserId = 9_000_000_301
let userId: number

// The settings row is shared by every integration file, so each test leaves it as the migration seeded it.
const resetSettings = () =>
  db
    .update(settings)
    .set({ timezone: 'America/Sao_Paulo', updatedBy: null })
    .where(eq(settings.id, 1))

beforeAll(async () => {
  await runMigrations(DATABASE_URL)
  await resetSettings()
})
beforeEach(async () => {
  const [user] = await db
    .insert(users)
    .values({ telegramUserId, name: 'Ana' })
    .returning({ id: users.id })
  userId = user?.id ?? expect.unreachable('user insert returned no row')
})
afterEach(async () => {
  await resetSettings()
  await db.delete(users).where(eq(users.telegramUserId, telegramUserId))
})
afterAll(() => database.close())

async function sqlStateOf(query: Promise<unknown>) {
  const error = await query.then(
    () => expect.unreachable('query should have been rejected'),
    (error: unknown) => error as { code?: string; cause?: { code?: string } },
  )
  return error.cause?.code ?? error.code
}

async function countSettings() {
  const [row] = await db.select({ total: count() }).from(settings)
  return row?.total
}

async function settingsRow() {
  const [row] = await db.select().from(settings)
  return row ?? expect.unreachable('settings row is missing')
}

describe('settings migration', () => {
  it('creates the settings table with one row in the default timezone', async () => {
    const admin = postgres(DATABASE_URL, { max: 1, onnotice: () => {} })
    const name = `viatica_settings_${process.pid}_${Date.now()}`
    const url = new URL(DATABASE_URL)
    url.pathname = `/${name}`
    await admin.unsafe(`create database "${name}"`)
    const fresh = postgres(url.toString(), { max: 1 })
    try {
      await runMigrations(url.toString())

      const columns = await fresh`
        select column_name, data_type, is_nullable, column_default
        from information_schema.columns
        where table_schema = 'public' and table_name = 'settings'
        order by ordinal_position`
      const primaryKey = await fresh`
        select kcu.column_name
        from information_schema.table_constraints tc
        join information_schema.key_column_usage kcu using (constraint_schema, constraint_name)
        where tc.table_schema = 'public' and tc.table_name = 'settings'
          and tc.constraint_type = 'PRIMARY KEY'`
      const constraintsOfType = (type: string) => fresh`
        select pg_get_constraintdef(oid) as definition
        from pg_constraint
        where conrelid = 'public.settings'::regclass and contype = ${type}`
      const rows = await fresh`select id, timezone, updated_by from settings`

      expect(columns.map((row) => ({ ...row }))).toEqual([
        { column_name: 'id', data_type: 'smallint', is_nullable: 'NO', column_default: '1' },
        { column_name: 'timezone', data_type: 'text', is_nullable: 'NO', column_default: null },
        {
          column_name: 'updated_at',
          data_type: 'timestamp with time zone',
          is_nullable: 'NO',
          column_default: 'now()',
        },
        {
          column_name: 'updated_by',
          data_type: 'integer',
          is_nullable: 'YES',
          column_default: null,
        },
      ])
      expect(primaryKey.map((row) => row.column_name)).toEqual(['id'])
      expect((await constraintsOfType('f')).map((row) => row.definition)).toEqual([
        'FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL',
      ])
      expect((await constraintsOfType('c')).map((row) => row.definition)).toEqual([
        'CHECK ((id = 1))',
      ])
      expect(rows.map((row) => ({ ...row }))).toEqual([
        { id: 1, timezone: 'America/Sao_Paulo', updated_by: null },
      ])
    } finally {
      await fresh.end()
      await admin.unsafe(`drop database if exists "${name}" with (force)`)
      await admin.end()
    }
  })
})

describe('settings table', () => {
  it('rejects a second row with another id', async () => {
    const state = await sqlStateOf(
      db.execute(sql`insert into settings (id, timezone) values (2, 'UTC')`),
    )

    expect(state).toBe('23514')
    expect(await countSettings()).toBe(1)
  })

  it('rejects a second row with the default id', async () => {
    const state = await sqlStateOf(db.execute(sql`insert into settings (timezone) values ('UTC')`))

    expect(state).toBe('23505')
    expect(await countSettings()).toBe(1)
  })

  it('forgets who changed the timezone when that user is deleted', async () => {
    await setTimezone(db, 'Europe/Lisbon', userId)

    await db.delete(users).where(eq(users.id, userId))

    expect((await settingsRow()).updatedBy).toBeNull()
  })
})

describe('getTimezone', () => {
  it('returns the seeded default timezone', async () => {
    expect(await getTimezone(db)).toBe('America/Sao_Paulo')
  })
})

describe('setTimezone', () => {
  it('stores the timezone with who changed it and when', async () => {
    await db
      .update(settings)
      .set({ updatedAt: new Date('2000-01-01T00:00:00Z') })
      .where(eq(settings.id, 1))

    const stored = await setTimezone(db, 'Europe/Lisbon', userId)
    const row = await settingsRow()
    const [clock] = await db.execute<{ now: string }>(sql`select now()::text as now`)

    expect(stored).toBe('Europe/Lisbon')
    expect(await getTimezone(db)).toBe('Europe/Lisbon')
    expect(row.updatedBy).toBe(userId)
    const now = new Date(clock?.now ?? '').getTime()
    expect(Math.abs(now - row.updatedAt.getTime())).toBeLessThan(60_000)
  })

  it.each([
    ['europe/lisbon', 'Europe/Lisbon'],
    ['utc', 'UTC'],
  ])('stores %s as %s', async (name, resolved) => {
    expect(await setTimezone(db, name, userId)).toBe(resolved)
    expect(await getTimezone(db)).toBe(resolved)
  })

  it.each(['Lisbon', '', '+03:00'])('rejects %j and leaves the setting unchanged', async (name) => {
    const before = await settingsRow()

    await expect(setTimezone(db, name, userId)).rejects.toThrow(RangeError)

    expect(await settingsRow()).toEqual(before)
  })
})
