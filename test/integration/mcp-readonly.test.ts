import { inArray } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import { getBudgetForMonth, listBudgets } from '../../src/db/budgets.ts'
import { createDb } from '../../src/db/client.ts'
import {
  findMonthExpenses,
  findMonthExpensesWithAuthor,
  insertExpenses,
  type NewExpense,
} from '../../src/db/expenses.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import * as schema from '../../src/db/schema.ts'
import { budgets, expenses, users } from '../../src/db/schema.ts'
import { getTimezone } from '../../src/db/settings.ts'
import { listUsers } from '../../src/db/users.ts'
import { parseEnv } from '../../src/env.ts'
import { createMcp } from '../../src/mcp/server.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database
// The role is NOLOGIN until ops enable it, so the superuser test connection assumes it at startup.
const readonlySql = postgres(DATABASE_URL, {
  max: 1,
  onnotice: () => {},
  connection: { role: 'viatica_readonly' },
})
const readonlyDb = drizzle(readonlySql, { schema })

// Far above real Telegram ids and in a far month, so rows a running bot wrote never mix in.
const telegramUserIds = [9_000_000_151, 9_000_000_152]
const messageIds = [9_000_000_351, 9_000_000_352, 9_000_000_353]
const budgetMessageId = 9_000_000_354
const [m1, m2, m3] = messageIds as [number, number, number]
let zuleica: number

const { fetch: mcp } = createMcp({
  now: () => new Date('2091-03-15T15:00:00Z'),
  getTimezone: () => getTimezone(readonlyDb),
  listUsers: () => listUsers(readonlyDb),
  listBudgets: () => listBudgets(readonlyDb),
  getBudgetForMonth: (monthStart) => getBudgetForMonth(readonlyDb, monthStart),
  findMonthExpenses: (start, end) => findMonthExpenses(readonlyDb, start, end),
  findMonthExpensesWithAuthor: (start, end) => findMonthExpensesWithAuthor(readonlyDb, start, end),
})

async function callTool(name: string, args: object = {}) {
  const response = await mcp(
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    }),
  )
  const text = await response.text()
  const data = text.split('\n').find((line) => line.startsWith('data: '))
  const { result } = JSON.parse(data ? data.slice(6) : text)
  expect(result.isError, JSON.stringify(result)).toBeFalsy()
  return result.structuredContent
}

beforeAll(() => runMigrations(DATABASE_URL))
beforeEach(async () => {
  const rows = await db
    .insert(users)
    .values([
      { telegramUserId: telegramUserIds[0] as number, name: 'Zuleica Teste' },
      { telegramUserId: telegramUserIds[1] as number, name: 'Yago Teste' },
    ])
    .returning({ id: users.id, telegramUserId: users.telegramUserId })
  zuleica =
    rows.find((r) => r.telegramUserId === telegramUserIds[0])?.id ??
    expect.unreachable('user insert returned no row')
  await db.insert(budgets).values({
    monthlyAmount: '9000.00',
    effectiveFrom: '2091-03-01',
    telegramUserMessageId: budgetMessageId,
  })
})
afterEach(async () => {
  await db.delete(expenses).where(inArray(expenses.telegramUserMessageId, messageIds))
  await db.delete(budgets).where(inArray(budgets.telegramUserMessageId, [budgetMessageId]))
  await db.delete(users).where(inArray(users.telegramUserId, telegramUserIds))
})
afterAll(async () => {
  await readonlySql.end()
  await database.close()
})

function expense(messageId: number, overrides: Partial<NewExpense>): NewExpense {
  return {
    userId: zuleica,
    originalAmount: '100.00',
    originalCurrency: 'BRL',
    baseAmount: '100.00',
    exchangeRate: '1',
    conversionStatus: 'converted',
    category: 'food',
    description: 'item',
    purchasedAt: new Date('2091-03-10T12:00:00.000Z'),
    usageStart: '2091-03-10',
    usageEnd: '2091-03-10',
    telegramUserMessageId: messageId,
    itemIndex: 0,
    ...overrides,
  }
}

it('connects as the read-only role', async () => {
  const [row] = await readonlySql`select current_user`
  expect(row?.current_user).toBe('viatica_readonly')
})

it('reports the month through the read-only role, leaving deleted expenses out', async () => {
  await insertExpenses(db, [
    expense(m1, { category: 'food', baseAmount: '250.00', description: 'jantar' }),
    expense(m2, {
      category: 'leisure',
      baseAmount: '80.00',
      usageStart: '2091-03-12',
      usageEnd: '2091-03-12',
    }),
    expense(m3, { category: 'shopping', baseAmount: '999.00', deletedAt: new Date() }),
  ])

  expect(await callTool('get_monthly_summary', { month: '2091-03' })).toMatchObject({
    month: '2091-03',
    totalBrl: 330,
    byPerson: [{ name: 'Zuleica Teste', brl: 330 }],
    byCategory: [
      { category: 'food', brl: 250 },
      { category: 'leisure', brl: 80 },
    ],
    budgetBrl: 9000,
    committedBrl: 330,
    remainingBrl: 8670,
  })

  const listed = await callTool('list_expenses', { month: '2091-03', person: 'zuleica' })
  expect(listed.expenses.map((e: { description: string }) => e.description)).toEqual([
    'jantar',
    'item',
  ])

  expect((await callTool('get_budgets')).budgets).toContainEqual(
    expect.objectContaining({ monthlyBrl: 9000, effectiveMonth: '2091-03' }),
  )
  expect(await callTool('get_today_balance')).toMatchObject({
    budgetSet: true,
    monthBudgetBrl: 9000,
    monthCommittedBrl: 330,
  })
})
