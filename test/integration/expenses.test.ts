import { count, eq, inArray, sql } from 'drizzle-orm'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { expenses, users } from '../../src/db/schema.ts'
import { parseEnv } from '../../src/env.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Far above real Telegram ids, so cleanup never touches rows a running bot wrote.
const telegramUserId = 9_000_000_101
const messageIds = [9_000_000_201, 5_000_000_000]
let userId: number

beforeAll(() => runMigrations(DATABASE_URL))
beforeEach(async () => {
  const [user] = await db
    .insert(users)
    .values({ telegramUserId, name: 'Ana' })
    .returning({ id: users.id })
  userId = user?.id ?? expect.unreachable('user insert returned no row')
})
afterEach(async () => {
  // Expenses first: the user link has no ON DELETE action.
  await db.delete(expenses).where(inArray(expenses.telegramUserMessageId, messageIds))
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

async function countByMessage(messageId: number) {
  const [row] = await db
    .select({ total: count() })
    .from(expenses)
    .where(eq(expenses.telegramUserMessageId, messageId))
  return row?.total
}

function pendingExpense(overrides: Partial<typeof expenses.$inferInsert> = {}) {
  return {
    userId,
    originalAmount: '25.00',
    originalCurrency: 'EUR',
    conversionStatus: 'pending' as const,
    category: 'food' as const,
    description: 'lunch',
    purchasedAt: new Date('2026-04-01T12:00:00.000Z'),
    usageStart: '2026-04-01',
    usageEnd: '2026-04-01',
    telegramUserMessageId: 9_000_000_201,
    ...overrides,
  }
}

describe('expenses migration', () => {
  it('creates the expenses table and its enums on an empty database', async () => {
    const admin = postgres(DATABASE_URL, { max: 1, onnotice: () => {} })
    const name = `viatica_expenses_${process.pid}_${Date.now()}`
    const url = new URL(DATABASE_URL)
    url.pathname = `/${name}`
    await admin.unsafe(`create database "${name}"`)
    const fresh = postgres(url.toString(), { max: 1 })
    try {
      await runMigrations(url.toString())

      const columns = await fresh`
        select column_name, data_type, udt_name, numeric_precision, numeric_scale,
          character_maximum_length, is_nullable, is_identity, identity_generation, column_default
        from information_schema.columns
        where table_schema = 'public' and table_name = 'expenses'
        order by ordinal_position`
      const primaryKey = await fresh`
        select kcu.column_name
        from information_schema.table_constraints tc
        join information_schema.key_column_usage kcu using (constraint_schema, constraint_name)
        where tc.table_schema = 'public' and tc.table_name = 'expenses'
          and tc.constraint_type = 'PRIMARY KEY'`
      const foreignKeys = await fresh`
        select pg_get_constraintdef(oid) as definition
        from pg_constraint
        where conrelid = 'public.expenses'::regclass and contype = 'f'`
      const enumLabels = (type: string) => fresh`
        select e.enumlabel
        from pg_enum e join pg_type t on t.oid = e.enumtypid
        where t.typname = ${type}
        order by e.enumsortorder`

      const column = (
        column_name: string,
        data_type: string,
        udt_name: string,
        is_nullable: 'YES' | 'NO',
        extra: Partial<Record<string, unknown>> = {},
      ) => ({
        column_name,
        data_type,
        udt_name,
        numeric_precision: null,
        numeric_scale: null,
        character_maximum_length: null,
        is_nullable,
        is_identity: 'NO',
        identity_generation: null,
        column_default: null,
        ...extra,
      })
      expect(columns.map((row) => ({ ...row }))).toEqual([
        column('id', 'integer', 'int4', 'NO', {
          numeric_precision: 32,
          numeric_scale: 0,
          is_identity: 'YES',
          identity_generation: 'ALWAYS',
        }),
        column('user_id', 'integer', 'int4', 'NO', { numeric_precision: 32, numeric_scale: 0 }),
        column('original_amount', 'numeric', 'numeric', 'NO', {
          numeric_precision: 14,
          numeric_scale: 2,
        }),
        column('original_currency', 'character', 'bpchar', 'NO', { character_maximum_length: 3 }),
        column('base_amount', 'numeric', 'numeric', 'YES', {
          numeric_precision: 14,
          numeric_scale: 2,
        }),
        column('exchange_rate', 'numeric', 'numeric', 'YES', {
          numeric_precision: 18,
          numeric_scale: 8,
        }),
        column('conversion_status', 'USER-DEFINED', 'conversion_status', 'NO'),
        column('category', 'USER-DEFINED', 'expense_category', 'NO'),
        column('description', 'text', 'text', 'NO'),
        column('purchased_at', 'timestamp with time zone', 'timestamptz', 'NO'),
        column('usage_start', 'date', 'date', 'NO'),
        column('usage_end', 'date', 'date', 'NO'),
        column('telegram_user_message_id', 'bigint', 'int8', 'NO', {
          numeric_precision: 64,
          numeric_scale: 0,
        }),
        column('item_index', 'smallint', 'int2', 'NO', {
          numeric_precision: 16,
          numeric_scale: 0,
          column_default: '0',
        }),
        column('telegram_bot_message_id', 'bigint', 'int8', 'YES', {
          numeric_precision: 64,
          numeric_scale: 0,
        }),
        column('deleted_at', 'timestamp with time zone', 'timestamptz', 'YES'),
        column('created_at', 'timestamp with time zone', 'timestamptz', 'NO', {
          column_default: 'now()',
        }),
        column('updated_at', 'timestamp with time zone', 'timestamptz', 'NO', {
          column_default: 'now()',
        }),
      ])
      expect(primaryKey.map((row) => row.column_name)).toEqual(['id'])
      expect(foreignKeys.map((row) => row.definition)).toEqual([
        'FOREIGN KEY (user_id) REFERENCES users(id)',
      ])
      expect((await enumLabels('expense_category')).map((row) => row.enumlabel)).toEqual([
        'food',
        'transport',
        'lodging',
        'leisure',
        'shopping',
        'other',
      ])
      expect((await enumLabels('conversion_status')).map((row) => row.enumlabel)).toEqual([
        'converted',
        'pending',
      ])
    } finally {
      await fresh.end()
      await admin.unsafe(`drop database if exists "${name}" with (force)`)
      await admin.end()
    }
  })
})

describe('expenses table', () => {
  it('reads back a stored expense unchanged', async () => {
    await db.insert(expenses).values(
      pendingExpense({
        originalAmount: '1234.56',
        purchasedAt: new Date('2026-04-01T02:30:00.000Z'),
        usageStart: '2026-03-31',
        usageEnd: '2026-03-31',
        telegramUserMessageId: 5_000_000_000,
      }),
    )

    const [row] = await db
      .select()
      .from(expenses)
      .where(eq(expenses.telegramUserMessageId, 5_000_000_000))

    expect(row?.originalAmount).toBe('1234.56')
    expect(row?.originalCurrency).toBe('EUR')
    expect(row?.conversionStatus).toBe('pending')
    expect(row?.category).toBe('food')
    expect(row?.description).toBe('lunch')
    expect(row?.purchasedAt.getTime()).toBe(Date.parse('2026-04-01T02:30:00.000Z'))
    expect(row?.usageStart).toBe('2026-03-31')
    expect(row?.usageEnd).toBe('2026-03-31')
    expect(row?.telegramUserMessageId).toBe(5_000_000_000)
    expect(typeof row?.telegramUserMessageId).toBe('number')
    expect(row?.itemIndex).toBe(0)
    expect(row?.baseAmount).toBeNull()
    expect(row?.exchangeRate).toBeNull()
    expect(row?.telegramBotMessageId).toBeNull()
    expect(row?.deletedAt).toBeNull()
  })

  it('rejects a category outside the fixed list', async () => {
    const state = await sqlStateOf(
      db.execute(sql`
        insert into expenses (user_id, original_amount, original_currency, conversion_status,
          category, description, purchased_at, usage_start, usage_end, telegram_user_message_id)
        values (${userId}, 25, 'EUR', 'pending', 'souvenirs', 'magnet', now(),
          '2026-04-01', '2026-04-01', 9000000201)`),
    )

    expect(state).toBe('22P02')
    expect(await countByMessage(9_000_000_201)).toBe(0)
  })

  it('stores the same message item once', async () => {
    await db.insert(expenses).values(pendingExpense({ itemIndex: 0 }))

    const state = await sqlStateOf(db.insert(expenses).values(pendingExpense({ itemIndex: 0 })))

    expect(state).toBe('23505')
    expect(await countByMessage(9_000_000_201)).toBe(1)
  })

  it('stores each item of one message separately', async () => {
    await db.insert(expenses).values(pendingExpense({ itemIndex: 0 }))
    await db.insert(expenses).values(pendingExpense({ itemIndex: 1 }))

    const rows = await db
      .select({ itemIndex: expenses.itemIndex })
      .from(expenses)
      .where(eq(expenses.telegramUserMessageId, 9_000_000_201))
      .orderBy(expenses.itemIndex)

    expect(rows.map((row) => row.itemIndex)).toEqual([0, 1])
  })

  it('rejects an expense for a user that does not exist', async () => {
    const state = await sqlStateOf(
      db.insert(expenses).values(pendingExpense({ userId: 2_147_483_647 })),
    )

    expect(state).toBe('23503')
  })

  it('rejects a usage period that ends before it starts', async () => {
    const state = await sqlStateOf(
      db
        .insert(expenses)
        .values(pendingExpense({ usageStart: '2026-04-02', usageEnd: '2026-04-01' })),
    )

    expect(state).toBe('23514')
    expect(await countByMessage(9_000_000_201)).toBe(0)
  })

  it('accepts a usage period of a single day', async () => {
    await db
      .insert(expenses)
      .values(pendingExpense({ usageStart: '2026-04-01', usageEnd: '2026-04-01' }))

    expect(await countByMessage(9_000_000_201)).toBe(1)
  })

  it.each([
    { conversionStatus: 'pending', baseAmount: '10.00', exchangeRate: '5.00000000' },
    { conversionStatus: 'pending', baseAmount: '10.00', exchangeRate: null },
    { conversionStatus: 'converted', baseAmount: null, exchangeRate: null },
    { conversionStatus: 'converted', baseAmount: '10.00', exchangeRate: null },
  ] as const)(
    'rejects a $conversionStatus expense with base $baseAmount and rate $exchangeRate',
    async (fields) => {
      const state = await sqlStateOf(db.insert(expenses).values(pendingExpense(fields)))

      expect(state).toBe('23514')
      expect(await countByMessage(9_000_000_201)).toBe(0)
    },
  )

  it('stores a converted expense with its BRL amount and rate', async () => {
    await db.insert(expenses).values(
      pendingExpense({
        conversionStatus: 'converted',
        baseAmount: '62.50',
        exchangeRate: '6.25000000',
      }),
    )

    const [row] = await db
      .select({ baseAmount: expenses.baseAmount, exchangeRate: expenses.exchangeRate })
      .from(expenses)
      .where(eq(expenses.telegramUserMessageId, 9_000_000_201))

    expect(row).toEqual({ baseAmount: '62.50', exchangeRate: '6.25000000' })
  })
})
