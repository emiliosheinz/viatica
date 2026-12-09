import { describe, expect, it, vi } from 'vitest'
import {
  alertLine,
  budgetNotes,
  checkBudgetAlerts,
  futureMonthLine,
  reachesAlert,
  usageMonths,
} from './alerts.ts'
import type { Allocatable } from './allocation.ts'

const day = (d: string, amount = '300.00'): Allocatable => ({
  baseAmount: amount,
  usageStart: d,
  usageEnd: d,
})
const now = new Date('2026-03-10T15:00:00Z')

function setup(
  budgets: Record<string, string>,
  stored: Allocatable[],
  claimed = new Set<string>(),
) {
  const claimBudgetAlert = vi.fn(
    async (month: string) => !claimed.has(month) && !!claimed.add(month),
  )
  const findMonthExpenses = vi.fn(async (from: string, to: string) =>
    stored.filter((e) => e.usageStart <= to && e.usageEnd >= from),
  )
  return {
    claimBudgetAlert,
    findMonthExpenses,
    deps: {
      getTimezone: async () => 'America/Sao_Paulo',
      getBudgetForMonth: async (start: string) =>
        budgets[start] ? { monthlyAmount: budgets[start] } : null,
      findMonthExpenses,
      claimBudgetAlert,
    },
  }
}

describe('usageMonths', () => {
  it('lists every month a stay allocates to', () => {
    const stay = { baseAmount: '900.00', usageStart: '2026-04-20', usageEnd: '2026-05-20' }
    expect(usageMonths(stay)).toEqual(['2026-04', '2026-05'])
  })

  it('leaves out the month of a check-out day, which holds no night', () => {
    const stay = { baseAmount: '900.00', usageStart: '2026-04-28', usageEnd: '2026-05-01' }
    expect(usageMonths(stay)).toEqual(['2026-04'])
  })

  it('crosses the year', () => {
    const stay = { baseAmount: '900.00', usageStart: '2026-12-30', usageEnd: '2027-01-03' }
    expect(usageMonths(stay)).toEqual(['2026-12', '2027-01'])
  })

  it('is empty for a pending expense', () => {
    expect(
      usageMonths({ baseAmount: null, usageStart: '2026-04-02', usageEnd: '2026-04-02' }),
    ).toEqual([])
  })
})

describe('lines', () => {
  it('writes the committed line', () => {
    expect(futureMonthLine('2026-04', 730_000, '15000.00')).toBe(
      'Lançado para abril de 2026: R$ 7.300,00 comprometidos de R$ 15.000,00.',
    )
  })

  it('writes the no-budget line', () => {
    expect(futureMonthLine('2026-04', 0, null)).toBe(
      'Lançado para abril de 2026: nenhum orçamento definido.',
    )
  })

  it('writes the alert line', () => {
    expect(alertLine('2026-04', 1_210_000, '15000.00')).toBe(
      'Os gastos de abril de 2026 chegaram a 80% do orçamento (R$ 12.100,00 de R$ 15.000,00).',
    )
  })

  it('alerts from exactly 80%', () => {
    expect(reachesAlert(1_199_999, '15000.00')).toBe(false)
    expect(reachesAlert(1_200_000, '15000.00')).toBe(true)
  })
})

describe('budgetNotes', () => {
  it('adds the committed line for a future month, new rows included', async () => {
    const stored = [day('2026-04-05', '7000.00'), day('2026-04-06')]
    const { deps } = setup({ '2026-03-01': '15000.00', '2026-04-01': '15000.00' }, stored)
    expect(await budgetNotes(deps, [day('2026-04-06')], now)).toEqual([
      'Lançado para abril de 2026: R$ 7.300,00 comprometidos de R$ 15.000,00.',
    ])
  })

  it('says no budget is set and never alerts without one', async () => {
    const { deps, claimBudgetAlert } = setup({}, [day('2026-04-06', '99999.00')])
    expect(await budgetNotes(deps, [day('2026-04-06')], now)).toEqual([
      'Lançado para abril de 2026: nenhum orçamento definido.',
    ])
    expect(claimBudgetAlert).not.toHaveBeenCalled()
  })

  it('checks the current month for the alert without a future line', async () => {
    const stored = [day('2026-03-12', '12100.00')]
    const { deps } = setup({ '2026-03-01': '15000.00' }, stored)
    expect(await budgetNotes(deps, [day('2026-03-12', '12100.00')], now)).toEqual([
      'Os gastos de março de 2026 chegaram a 80% do orçamento (R$ 12.100,00 de R$ 15.000,00).',
    ])
  })

  it('does not alert twice for the same month', async () => {
    const stored = [day('2026-03-12', '12100.00')]
    const { deps } = setup({ '2026-03-01': '15000.00' }, stored)
    await budgetNotes(deps, stored, now)
    expect(await budgetNotes(deps, stored, now)).toEqual([])
  })

  it('stays silent below 80%', async () => {
    const stored = [day('2026-03-12', '11999.99')]
    const { deps } = setup({ '2026-03-01': '15000.00' }, stored)
    expect(await budgetNotes(deps, stored, now)).toEqual([])
  })

  it('ignores past months', async () => {
    const stored = [day('2026-02-12', '14000.00')]
    const { deps, findMonthExpenses } = setup({ '2026-02-01': '15000.00' }, stored)
    expect(await budgetNotes(deps, stored, now)).toEqual([])
    expect(findMonthExpenses).not.toHaveBeenCalled()
  })

  it('treats each month of a stay on its own, future lines before alerts', async () => {
    const stay = { baseAmount: '15000.00', usageStart: '2026-04-20', usageEnd: '2026-05-20' }
    const { deps } = setup({ '2026-04-01': '6000.00', '2026-05-01': '10000.00' }, [stay])
    expect(await budgetNotes(deps, [stay], now)).toEqual([
      'Lançado para abril de 2026: R$ 5.500,00 comprometidos de R$ 6.000,00.',
      'Lançado para maio de 2026: R$ 9.500,00 comprometidos de R$ 10.000,00.',
      'Os gastos de abril de 2026 chegaram a 80% do orçamento (R$ 5.500,00 de R$ 6.000,00).',
      'Os gastos de maio de 2026 chegaram a 80% do orçamento (R$ 9.500,00 de R$ 10.000,00).',
    ])
  })
})

describe('checkBudgetAlerts', () => {
  it('returns the alert lines of the given months', async () => {
    const stored = [day('2026-03-12', '12100.00')]
    const { deps } = setup({ '2026-03-01': '15000.00' }, stored)
    expect(await checkBudgetAlerts(deps, ['2026-03'])).toEqual([
      'Os gastos de março de 2026 chegaram a 80% do orçamento (R$ 12.100,00 de R$ 15.000,00).',
    ])
  })
})
