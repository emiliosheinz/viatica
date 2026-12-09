import { readFile } from 'node:fs/promises'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runMigrations } from '../../src/db/migrate.ts'
import { parseEnv } from '../../src/env.ts'

const { DATABASE_URL } = parseEnv(process.env)
// SET ROLE needs the test user to be a superuser or a member of the role; the compose and CI user is a superuser.
const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => {} })
const migration = await readFile(
  new URL('../../drizzle/0005_readonly_role.sql', import.meta.url),
  'utf8',
)

beforeAll(() => runMigrations(DATABASE_URL))
afterAll(() => sql.end())

/** Runs the migration's statements the way drizzle splits them. */
async function applyMigration(target: postgres.Sql, sqlText = migration) {
  for (const statement of sqlText.split('--> statement-breakpoint')) await target.unsafe(statement)
}

const rollback = new Error('rollback')

/** Runs `work` in a transaction that is always rolled back, so neither the role nor scratch tables leak. */
async function inRolledBackTransaction(work: (tx: postgres.TransactionSql) => Promise<void>) {
  await sql
    .begin(async (tx) => {
      await work(tx)
      throw rollback
    })
    .catch((error: unknown) => {
      if (error !== rollback) throw error
    })
}

async function sqlStateOf(tx: postgres.TransactionSql, query: string) {
  return tx
    .savepoint((savepoint) => savepoint.unsafe(query))
    .then(
      () => expect.unreachable(`${query} should have been rejected`),
      (error: { code?: string }) => error.code,
    )
}

describe('read-only role migration', () => {
  it('creates the role without login on a cluster where it does not exist', async () => {
    const scratch = `viatica_readonly_${process.pid}_${Date.now()}`
    const url = new URL(DATABASE_URL)
    url.pathname = `/${scratch}`
    await sql.unsafe(`create database "${scratch}"`)
    const fresh = postgres(url.toString(), { max: 1, onnotice: () => {} })
    try {
      await applyMigration(fresh, migration.replaceAll('viatica_readonly', scratch))

      const roles = await sql`select rolcanlogin from pg_roles where rolname = ${scratch}`
      expect(roles.map((role) => ({ ...role }))).toEqual([{ rolcanlogin: false }])
    } finally {
      await fresh.end()
      await sql.unsafe(`drop database if exists "${scratch}"`)
      await sql.unsafe(`drop role if exists "${scratch}"`)
    }
  })

  it('applies again where the role already exists', async () => {
    await expect(applyMigration(sql)).resolves.toBeUndefined()
  })

  it('ships no login or password', () => {
    expect(migration).not.toMatch(/PASSWORD/i)
    expect(migration).not.toMatch(/(?<!NO)LOGIN/i)
  })
})

describe('viatica_readonly', () => {
  it('reads every table in public', async () => {
    await inRolledBackTransaction(async (tx) => {
      const tables = await tx`select tablename from pg_tables where schemaname = 'public'`
      expect(tables.length).toBeGreaterThan(0)
      // PUBLIC can use the schema by default; take that away so only the role's own grant counts.
      await tx`revoke usage on schema public from public`
      await tx`set local role viatica_readonly`
      const [role] = await tx`select current_user`
      expect(role?.current_user).toBe('viatica_readonly')
      for (const { tablename } of tables) {
        await expect(tx.unsafe(`select count(*) from "${tablename}"`)).resolves.toHaveLength(1)
      }
    })
  })

  it('cannot insert, update, delete, truncate or create tables', async () => {
    await inRolledBackTransaction(async (tx) => {
      await tx`set local role viatica_readonly`
      expect(await sqlStateOf(tx, `insert into settings (id, timezone) values (2, 'UTC')`)).toBe(
        '42501',
      )
      expect(await sqlStateOf(tx, `update settings set timezone = 'UTC'`)).toBe('42501')
      expect(await sqlStateOf(tx, 'delete from settings')).toBe('42501')
      expect(await sqlStateOf(tx, 'truncate settings')).toBe('42501')
      expect(await sqlStateOf(tx, 'create table readonly_probe (id int)')).toBe('42501')
    })
  })

  it('reads but cannot write a table created after the migration', async () => {
    await inRolledBackTransaction(async (tx) => {
      await tx`create table readonly_later (id int)`
      await tx`insert into readonly_later values (1)`
      await tx`set local role viatica_readonly`

      const rows = await tx`select id from readonly_later`
      expect(rows.map((row) => row.id)).toEqual([1])
      expect(await sqlStateOf(tx, 'insert into readonly_later values (2)')).toBe('42501')
    })
  })
})
