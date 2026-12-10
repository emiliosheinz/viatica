import { describe, expect, it, vi } from 'vitest'
import type { Allocatable } from './allocation.ts'
import { balanceLine, computeDailyBalance, getDailyBalance } from './daily-limit.ts'

const spend = (amount: string, usageStart: string, usageEnd = usageStart): Allocatable => ({
  baseAmount: amount,
  usageStart,
  usageEnd,
})
const budget = '15000.00'

describe('computeDailyBalance', () => {
  it('spreads what is left of the month over the remaining days and subtracts today', () => {
    const balance = computeDailyBalance({
      budget,
      expenses: [spend('4000.00', '2026-04-01', '2026-04-14'), spend('200.00', '2026-04-15')],
      today: '2026-04-15',
    })

    expect(balance).toEqual({ dailyLimit: 68_750, spentToday: 20_000, leftToday: 48_750 })
  })

  it('counts the nights of a stay used later in the month against every other day', () => {
    // 3,000 over 10 nights, Apr 21 to May 1, all of them in April.
    const stay = spend('3000.00', '2026-04-21', '2026-05-01')

    expect(computeDailyBalance({ budget, expenses: [stay], today: '2026-04-01' }).dailyLimit).toBe(
      40_000,
    )
    expect(computeDailyBalance({ budget, expenses: [], today: '2026-04-01' }).dailyLimit).toBe(
      50_000,
    )
  })

  it('reports the overspend today and shrinks the limit of the next day', () => {
    const expenses = [spend('4000.00', '2026-04-01', '2026-04-14'), spend('800.00', '2026-04-15')]

    expect(computeDailyBalance({ budget, expenses, today: '2026-04-15' })).toEqual({
      dailyLimit: 68_750,
      spentToday: 80_000,
      leftToday: -11_250,
    })
    expect(computeDailyBalance({ budget, expenses, today: '2026-04-16' }).dailyLimit).toBe(68_000)
  })

  it('gives the whole remainder to the last day of the month', () => {
    const balance = computeDailyBalance({
      budget,
      expenses: [spend('14000.00', '2026-04-01', '2026-04-29'), spend('250.00', '2026-04-30')],
      today: '2026-04-30',
    })

    expect(balance).toEqual({ dailyLimit: 100_000, spentToday: 25_000, leftToday: 75_000 })
  })

  it('counts only the nights of a stay that fall today', () => {
    // 3,000 over 10 nights, Apr 10 to Apr 20: 300 a night.
    const balance = computeDailyBalance({
      budget,
      expenses: [spend('3000.00', '2026-04-10', '2026-04-20')],
      today: '2026-04-15',
    })

    expect(balance).toEqual({ dailyLimit: 76_875, spentToday: 30_000, leftToday: 46_875 })
  })

  it('rounds the daily limit down so it never overstates what is left', () => {
    const balance = computeDailyBalance({
      budget: '1000.00',
      expenses: [spend('1000.01', '2026-04-01', '2026-04-20')],
      today: '2026-04-21',
    })

    expect(balance).toEqual({ dailyLimit: -1, spentToday: 0, leftToday: -1 })
  })
})

describe('balanceLine', () => {
  it('says how much is left today', () => {
    expect(balanceLine({ dailyLimit: 50_000, spentToday: 18_750, leftToday: 31_250 })).toBe(
      'Restam hoje: R$ 312,50',
    )
  })

  it('says zero is left when today is spent exactly', () => {
    expect(balanceLine({ dailyLimit: 5_000, spentToday: 5_000, leftToday: 0 })).toBe(
      'Restam hoje: R$ 0,00',
    )
  })

  it('names the overspend and that later days shrink', () => {
    expect(balanceLine({ dailyLimit: 5_000, spentToday: 9_000, leftToday: -4_000 })).toBe(
      'Limite de hoje excedido em R$ 40,00; os próximos dias foram reduzidos.',
    )
  })

  it('says no budget is defined when there is none', () => {
    expect(balanceLine(null)).toBe('Nenhum orçamento definido')
  })
})

describe('getDailyBalance', () => {
  const setup = (monthlyAmount: string | null) => ({
    getTimezone: vi.fn(async () => 'America/Sao_Paulo'),
    getBudgetForMonth: vi.fn(async (_monthStart: string) =>
      monthlyAmount === null ? null : { monthlyAmount },
    ),
    findMonthExpenses: vi.fn(async (_start: string, _end: string): Promise<Allocatable[]> => []),
  })

  it('returns null without reading expenses when the month has no budget', async () => {
    const deps = setup(null)

    expect(await getDailyBalance(deps, new Date('2026-04-15T15:00:00Z'))).toBeNull()
    expect(deps.findMonthExpenses).not.toHaveBeenCalled()
  })

  it('uses the local day to pick the month, so late-night UTC still counts as April', async () => {
    const deps = setup(budget)

    const balance = await getDailyBalance(deps, new Date('2026-05-01T02:00:00Z'))

    expect(deps.getBudgetForMonth).toHaveBeenCalledWith('2026-04-01')
    expect(deps.findMonthExpenses).toHaveBeenCalledWith('2026-04-01', '2026-04-30')
    expect(balance).toEqual({ dailyLimit: 1_500_000, spentToday: 0, leftToday: 1_500_000 })
  })
})
