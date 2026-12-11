import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { type Allocatable, allocate, toCents } from '../budget/allocation.ts'
import { getBalance, getMonthBalance } from '../budget/daily-limit.ts'
import type { findMonthExpensesWithAuthor } from '../db/expenses.ts'
import { findPayer } from '../expenses/add-expenses.ts'
import { CATEGORIES } from '../expenses/categories.ts'
import { getMonthSummary } from '../expenses/summary.ts'
import { localDay, monthBounds, monthOf } from '../time/timezone.ts'

type ExpenseRow = Awaited<ReturnType<typeof findMonthExpensesWithAuthor>>[number]

/** Read-only queries the tools run; index.ts backs them with the read-only role's connection. */
export type McpDeps = {
  now: () => Date
  getTimezone: () => Promise<string>
  listUsers: () => Promise<{ id: number; name: string }[]>
  listBudgets: () => Promise<{ monthlyAmount: string; effectiveFrom: string; createdAt: Date }[]>
  getBudgetForMonth: (monthStart: string) => Promise<{ monthlyAmount: string } | null>
  findMonthExpenses: (monthStart: string, monthEnd: string) => Promise<Allocatable[]>
  findMonthExpensesWithAuthor: (monthStart: string, monthEnd: string) => Promise<ExpenseRow[]>
}

const monthInput = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'a month as YYYY-MM')
  .optional()
  .describe("Month as 'YYYY-MM'; defaults to the current month in the group's timezone")

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false }

/** BRL as a number with two decimals (123456 cents is 1234.56), the unit every tool reports. */
const brl = (cents: number) => cents / 100

const json = (value: Record<string, unknown>) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  structuredContent: value,
})

const toolError = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true })

/**
 * Logs a failing tool and answers with a generic error: the SDK would otherwise send the raw
 * exception, database host and role included, to the client and log nothing.
 */
function logged<Args extends unknown[], Result>(
  name: string,
  callback: (...args: Args) => Promise<Result>,
) {
  return async (...args: Args) => {
    try {
      return await callback(...args)
    } catch (error) {
      console.error(`mcp: ${name} failed`, error)
      return toolError('Could not read the data; try again later.')
    }
  }
}

function buildServer(deps: McpDeps) {
  const server = new McpServer({ name: 'viatica', version: '1.0.0' })
  const balanceDeps = {
    getTimezone: deps.getTimezone,
    getBudgetForMonth: deps.getBudgetForMonth,
    findMonthExpenses: deps.findMonthExpenses,
  }
  const resolveMonth = async (month: string | undefined) =>
    month ?? monthOf(localDay(deps.now(), await deps.getTimezone()))

  server.registerTool(
    'get_monthly_summary',
    {
      title: 'Monthly summary',
      description:
        "A month's spending in BRL: total, per person and per category, plus the month's budget, " +
        'what is committed to it and what is left. Expenses count in the month they are used ' +
        '(stays and flights spread per day), not the month they were bought.',
      inputSchema: z.object({ month: monthInput }),
      annotations: readOnly,
    },
    logged('get_monthly_summary', async ({ month }) => {
      const target = await resolveMonth(month)
      const summary = await getMonthSummary(deps, deps.now(), target)
      const balance = await getMonthBalance(balanceDeps, target)
      return json({
        month: target,
        totalBrl: brl(summary.total),
        byPerson: summary.byUser.map((u) => ({ name: u.name, brl: brl(u.cents) })),
        byCategory: summary.byCategory.map((c) => ({ category: c.category, brl: brl(c.cents) })),
        pendingConversionCount: summary.pendingCount,
        budgetBrl: balance && brl(balance.budget),
        committedBrl: balance && brl(balance.allocated),
        remainingBrl: balance && brl(balance.budget - balance.allocated),
      })
    }),
  )

  server.registerTool(
    'list_expenses',
    {
      title: 'List expenses',
      description:
        'Every expense used in a month, oldest usage first, optionally only one category or one ' +
        "person. brlInMonth is the share counted in that month; amountBrl is the whole expense's.",
      inputSchema: z.object({
        month: monthInput,
        category: z.enum(CATEGORIES).optional(),
        person: z
          .string()
          .optional()
          .describe('Name of who paid, as registered (first name works)'),
      }),
      annotations: readOnly,
    },
    logged('list_expenses', async ({ month, category, person }) => {
      const target = await resolveMonth(month)
      let payer: string | undefined
      if (person) {
        const users = await deps.listUsers()
        payer = findPayer(users, person)?.name
        if (!payer) {
          return toolError(
            `Unknown person "${person}". Known: ${users.map((u) => u.name).join(', ')}`,
          )
        }
      }
      const { monthStart, monthEnd } = monthBounds(target)
      const rows = (await deps.findMonthExpensesWithAuthor(monthStart, monthEnd))
        .filter(
          (row) => (!category || row.category === category) && (!payer || row.userName === payer),
        )
        .sort((a, b) => a.usageStart.localeCompare(b.usageStart) || a.id - b.id)
      return json({
        month: target,
        expenses: rows.map((row) => ({
          id: row.id,
          paidBy: row.userName,
          category: row.category,
          description: row.description,
          usageStart: row.usageStart,
          usageEnd: row.usageEnd,
          purchasedAt: row.purchasedAt.toISOString(),
          amountBrl: row.baseAmount && brl(toCents(row.baseAmount)),
          brlInMonth: row.baseAmount && brl(allocate(row, monthStart, monthEnd)),
          originalAmount: Number(row.originalAmount),
          originalCurrency: row.originalCurrency,
          exchangeRate: row.exchangeRate && Number(row.exchangeRate),
          conversionStatus: row.conversionStatus,
        })),
      })
    }),
  )

  server.registerTool(
    'get_budgets',
    {
      title: 'Budgets',
      description:
        'Every monthly budget set, in BRL. A month uses the latest budget whose effectiveMonth is ' +
        'on or before it; within one month the last one set wins.',
      annotations: readOnly,
    },
    logged('get_budgets', async () =>
      json({
        budgets: (await deps.listBudgets()).map((b) => ({
          monthlyBrl: brl(toCents(b.monthlyAmount)),
          effectiveMonth: monthOf(b.effectiveFrom),
          createdAt: b.createdAt.toISOString(),
        })),
      }),
    ),
  )

  server.registerTool(
    'get_today_balance',
    {
      title: "Today's balance",
      description:
        "Today's daily limit, spent and left (BRL, group's timezone), and the month's budget, " +
        'committed and left. nextDayLimitBrl is the new daily limit while today is overspent.',
      annotations: readOnly,
    },
    logged('get_today_balance', async () => {
      const now = deps.now()
      const timezone = await deps.getTimezone()
      const today = localDay(now, timezone)
      const balance = await getBalance(balanceDeps, now)
      if (!balance) return json({ today, timezone, budgetSet: false })
      return json({
        today,
        timezone,
        budgetSet: true,
        dailyLimitBrl: brl(balance.day.dailyLimit),
        spentTodayBrl: brl(balance.day.spentToday),
        leftTodayBrl: brl(balance.day.leftToday),
        monthBudgetBrl: brl(balance.budget),
        monthCommittedBrl: brl(balance.allocated),
        monthLeftBrl: brl(balance.monthLeft),
        nextDayLimitBrl: balance.nextDayLimit === null ? null : brl(balance.nextDayLimit),
      })
    }),
  )

  return server
}

/**
 * Serves MCP over Streamable HTTP with a fresh server per request. `close` ends open streams so
 * shutdown is not held up by them.
 */
export function createMcp(deps: McpDeps) {
  const handler = createMcpHandler(() => buildServer(deps), {
    onerror: (error) => console.error('mcp: request failed', error),
  })
  return { fetch: (request: Request) => handler.fetch(request), close: () => handler.close() }
}
