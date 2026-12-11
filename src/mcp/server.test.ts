import { describe, expect, it, vi } from 'vitest'
import { createMcp, type McpDeps } from './server.ts'

const PROTOCOL = '2025-06-18'

type Row = Awaited<ReturnType<McpDeps['findMonthExpensesWithAuthor']>>[number]

const row = (overrides: Partial<Row>): Row => ({
  id: 1,
  userName: 'Ana',
  category: 'food',
  description: 'almoço',
  originalAmount: '20.00',
  originalCurrency: 'EUR',
  exchangeRate: '6.25000000',
  baseAmount: '125.00',
  purchasedAt: new Date('2026-04-10T15:00:00Z'),
  usageStart: '2026-04-10',
  usageEnd: '2026-04-10',
  conversionStatus: 'converted',
  ...overrides,
})

const rows: Row[] = [
  row({
    id: 3,
    userName: 'Bruno',
    category: 'transport',
    baseAmount: '50.00',
    usageStart: '2026-04-12',
    usageEnd: '2026-04-12',
  }),
  row({ id: 1 }),
  // A stay from 4/25 to 5/05: 6 of its 10 nights fall in April.
  row({
    id: 2,
    category: 'lodging',
    description: 'airbnb',
    originalAmount: '1000.00',
    originalCurrency: 'BRL',
    exchangeRate: '1.00000000',
    baseAmount: '1000.00',
    usageStart: '2026-04-25',
    usageEnd: '2026-05-05',
  }),
  row({ id: 4, baseAmount: null, exchangeRate: null, conversionStatus: 'pending' }),
]

function setup(overrides: Partial<McpDeps> = {}) {
  const deps: McpDeps = {
    now: () => new Date('2026-04-20T12:00:00Z'),
    getTimezone: async () => 'America/Sao_Paulo',
    listUsers: async () => [
      { id: 1, name: 'Ana Souza' },
      { id: 2, name: 'Bruno' },
    ],
    listBudgets: async () => [
      {
        monthlyAmount: '15000.00',
        effectiveFrom: '2026-01-01',
        createdAt: new Date('2026-01-01T10:00:00Z'),
      },
    ],
    getBudgetForMonth: async () => ({ monthlyAmount: '15000.00' }),
    findMonthExpenses: async () => rows.filter((r) => r.conversionStatus === 'converted'),
    findMonthExpensesWithAuthor: async () => rows,
    ...overrides,
  }
  const fetch = createMcp(deps).fetch
  return async (method: string, params?: unknown) => {
    const response = await fetch(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': PROTOCOL,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
    )
    const text = await response.text()
    const data = text.split('\n').find((line) => line.startsWith('data: '))
    return JSON.parse(data ? data.slice(6) : text)
  }
}

async function callTool(rpc: ReturnType<typeof setup>, name: string, args: object = {}) {
  const { result } = await rpc('tools/call', { name, arguments: args })
  return result
}

describe('MCP server', () => {
  it('initializes', async () => {
    const rpc = setup()
    const { result } = await rpc('initialize', {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: 'grok', version: '1' },
    })
    expect(result.serverInfo.name).toBe('viatica')
    expect(result.capabilities.tools).toBeDefined()
  })

  it('lists exactly the four read-only tools', async () => {
    const { result } = await setup()('tools/list')
    const tools = result.tools as {
      name: string
      description: string
      inputSchema: object
      annotations: { readOnlyHint: boolean }
    }[]
    expect(tools.map((t) => t.name).sort()).toEqual([
      'get_budgets',
      'get_monthly_summary',
      'get_today_balance',
      'list_expenses',
    ])
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(0)
      expect(tool.inputSchema).toBeDefined()
      expect(tool.annotations.readOnlyHint).toBe(true)
    }
  })

  describe('get_monthly_summary', () => {
    it("summarizes the group's current month by usage, with the budget", async () => {
      const result = await callTool(setup(), 'get_monthly_summary')
      expect(result.isError).toBeFalsy()
      expect(result.structuredContent).toEqual({
        month: '2026-04',
        totalBrl: 775,
        byPerson: [
          { name: 'Ana', brl: 725 },
          { name: 'Bruno', brl: 50 },
        ],
        byCategory: [
          { category: 'food', brl: 125 },
          { category: 'transport', brl: 50 },
          { category: 'lodging', brl: 600 },
        ],
        pendingConversionCount: 1,
        budgetBrl: 15000,
        committedBrl: 775,
        remainingBrl: 14225,
      })
    })

    it('reads the month it is given and returns null budget fields without a budget', async () => {
      const months: string[] = []
      const rpc = setup({
        getBudgetForMonth: async () => null,
        findMonthExpensesWithAuthor: async (start) => {
          months.push(start)
          return []
        },
      })
      const result = await callTool(rpc, 'get_monthly_summary', { month: '2026-01' })
      expect(months).toEqual(['2026-01-01'])
      expect(result.structuredContent).toMatchObject({
        month: '2026-01',
        totalBrl: 0,
        budgetBrl: null,
        committedBrl: null,
        remainingBrl: null,
      })
    })

    it('rejects a month that does not exist', async () => {
      const result = await callTool(setup(), 'get_monthly_summary', { month: '2026-13' })
      expect(result.isError).toBe(true)
    })
  })

  describe('list_expenses', () => {
    it('lists the month oldest usage first, with the share counted in the month', async () => {
      const result = await callTool(setup(), 'list_expenses', { month: '2026-04' })
      const expenses = result.structuredContent.expenses
      expect(expenses.map((e: { id: number }) => e.id)).toEqual([1, 4, 3, 2])
      expect(expenses[0]).toEqual({
        id: 1,
        paidBy: 'Ana',
        category: 'food',
        description: 'almoço',
        usageStart: '2026-04-10',
        usageEnd: '2026-04-10',
        purchasedAt: '2026-04-10T15:00:00.000Z',
        amountBrl: 125,
        brlInMonth: 125,
        originalAmount: 20,
        originalCurrency: 'EUR',
        exchangeRate: 6.25,
        conversionStatus: 'converted',
      })
      expect(expenses[1]).toMatchObject({ amountBrl: null, brlInMonth: null, exchangeRate: null })
      expect(expenses[3]).toMatchObject({ amountBrl: 1000, brlInMonth: 600 })
    })

    it('filters by category', async () => {
      const result = await callTool(setup(), 'list_expenses', { category: 'lodging' })
      expect(result.structuredContent.expenses.map((e: { id: number }) => e.id)).toEqual([2])
    })

    it('filters by a person named by first name, ignoring case and accents', async () => {
      const rpc = setup({
        findMonthExpensesWithAuthor: async () =>
          rows.map((r) => ({ ...r, userName: r.userName === 'Ana' ? 'Ana Souza' : r.userName })),
      })
      const result = await callTool(rpc, 'list_expenses', { person: 'ÁNA' })
      expect(result.structuredContent.expenses.map((e: { id: number }) => e.id)).toEqual([1, 4, 2])
    })

    it('answers an unknown person with an error naming the known users', async () => {
      const result = await callTool(setup(), 'list_expenses', { person: 'Carla' })
      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain('Ana Souza, Bruno')
    })

    it('rejects a category outside the fixed list', async () => {
      const result = await callTool(setup(), 'list_expenses', { category: 'rent' })
      expect(result.isError).toBe(true)
    })
  })

  it('logs a failing query and answers with a generic error, not the raw exception', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('password authentication failed for user "viatica_readonly"')
    const rpc = setup({
      getTimezone: async () => {
        throw failure
      },
    })

    const result = await callTool(rpc, 'get_today_balance')

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toBe('Could not read the data; try again later.')
    expect(consoleError).toHaveBeenCalledWith('mcp: get_today_balance failed', failure)
    consoleError.mockRestore()
  })

  it('get_budgets lists every budget in BRL by effective month', async () => {
    const result = await callTool(setup(), 'get_budgets')
    expect(result.structuredContent).toEqual({
      budgets: [
        { monthlyBrl: 15000, effectiveMonth: '2026-01', createdAt: '2026-01-01T10:00:00.000Z' },
      ],
    })
  })

  describe('get_today_balance', () => {
    it("reports today's limit and the month's balance in the group's timezone", async () => {
      const result = await callTool(setup(), 'get_today_balance')
      // 15000 minus 775 committed on other days, over the 11 days from 4/20 to 4/30.
      expect(result.structuredContent).toMatchObject({
        today: '2026-04-20',
        timezone: 'America/Sao_Paulo',
        budgetSet: true,
        monthBudgetBrl: 15000,
        monthCommittedBrl: 775,
        monthLeftBrl: 14225,
        nextDayLimitBrl: null,
      })
      const { dailyLimitBrl, spentTodayBrl, leftTodayBrl } = result.structuredContent
      expect(Math.round((dailyLimitBrl - spentTodayBrl) * 100)).toBe(Math.round(leftTodayBrl * 100))
    })

    it('states the new daily limit while today is overspent', async () => {
      const today = { baseAmount: '2000.00', usageStart: '2026-04-20', usageEnd: '2026-04-20' }
      const rpc = setup({
        findMonthExpenses: async () => [
          ...rows.filter((r) => r.conversionStatus === 'converted'),
          today,
        ],
      })
      const result = await callTool(rpc, 'get_today_balance')
      // (15000 - 775 - 2000) over the 10 days from 4/21 to 4/30.
      expect(result.structuredContent).toMatchObject({
        spentTodayBrl: 2000,
        nextDayLimitBrl: 1222.5,
      })
      expect(result.structuredContent.leftTodayBrl).toBeLessThan(0)
    })

    it('says when no budget is set', async () => {
      const result = await callTool(
        setup({ getBudgetForMonth: async () => null }),
        'get_today_balance',
      )
      expect(result.structuredContent).toEqual({
        today: '2026-04-20',
        timezone: 'America/Sao_Paulo',
        budgetSet: false,
      })
    })
  })
})
