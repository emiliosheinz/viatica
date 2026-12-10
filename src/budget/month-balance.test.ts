import { describe, expect, it, vi } from 'vitest'
import { getMonthSummary } from '../expenses/summary.ts'
import type { Allocatable } from './allocation.ts'
import { getMonthBalance, monthBalanceReply } from './daily-limit.ts'

describe('getMonthBalance', () => {
  it("counts only the share of each expense that falls in the month, and reads that month's budget", async () => {
    const getBudgetForMonth = vi.fn(async (_monthStart: string) => ({ monthlyAmount: '15000.00' }))
    const findMonthExpenses = vi.fn(
      async (_start: string, _end: string): Promise<Allocatable[]> => [
        // Four nights, two of them in January.
        { baseAmount: '400.00', usageStart: '2026-12-30', usageEnd: '2027-01-03' },
        { baseAmount: '50.00', usageStart: '2027-01-10', usageEnd: '2027-01-10' },
      ],
    )

    const balance = await getMonthBalance(
      { getTimezone: async () => 'UTC', getBudgetForMonth, findMonthExpenses },
      '2027-01',
    )

    expect(getBudgetForMonth).toHaveBeenCalledWith('2027-01-01')
    expect(findMonthExpenses).toHaveBeenCalledWith('2027-01-01', '2027-01-31')
    expect(balance).toEqual({ month: '2027-01', budget: 1_500_000, allocated: 25_000 })
  })

  it('is null when the month has no budget', async () => {
    const balance = await getMonthBalance(
      {
        getTimezone: async () => 'UTC',
        getBudgetForMonth: async () => null,
        findMonthExpenses: async () => [],
      },
      '2027-01',
    )

    expect(balance).toBeNull()
    expect(monthBalanceReply('2027-01', balance)).toBe(
      'Nenhum orçamento definido para janeiro de 2027',
    )
  })

  it('says by how much the month is over budget', () => {
    expect(
      monthBalanceReply('2027-01', { month: '2027-01', budget: 100_000, allocated: 125_050 }),
    ).toBe(
      [
        'Orçamento de janeiro de 2027: R$ 1.000,00',
        'Já comprometido: R$ 1.250,50',
        'Orçamento do mês excedido em R$ 250,50',
      ].join('\n'),
    )
  })
})

describe('getMonthSummary for a named month', () => {
  it('reads that month instead of the current one', async () => {
    const findMonthExpensesWithAuthor = vi.fn(async (_start: string, _end: string) => [])

    const summary = await getMonthSummary(
      { getTimezone: async () => 'America/Sao_Paulo', findMonthExpensesWithAuthor },
      new Date('2026-12-10T15:00:00Z'),
      '2026-01',
    )

    expect(findMonthExpensesWithAuthor).toHaveBeenCalledWith('2026-01-01', '2026-01-31')
    expect(summary.month).toBe('2026-01')
  })
})
