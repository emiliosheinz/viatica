import { describe, expect, it } from 'vitest'
import type { Allocatable } from './allocation.ts'
import { balanceReply, getBalance } from './daily-limit.ts'

const spend = (amount: string, usageStart: string, usageEnd = usageStart): Allocatable => ({
  baseAmount: amount,
  usageStart,
  usageEnd,
})

const deps = (monthlyAmount: string | null, expenses: Allocatable[]) => ({
  getTimezone: async () => 'America/Sao_Paulo',
  getBudgetForMonth: async () => (monthlyAmount === null ? null : { monthlyAmount }),
  findMonthExpenses: async () => expenses,
})

const april15 = new Date('2026-04-15T15:00:00Z')

describe('getBalance', () => {
  it('adds what is left of the month, today included, to the day balance', async () => {
    const expenses = [spend('4000.00', '2026-04-01', '2026-04-14'), spend('200.00', '2026-04-15')]

    expect(await getBalance(deps('15000.00', expenses), april15)).toEqual({
      day: { dailyLimit: 68_750, spentToday: 20_000, leftToday: 48_750 },
      monthLeft: 1_080_000,
    })
  })

  it('counts only the nights of a stay that fall in the month', async () => {
    // 3,000 over 30 nights, Apr 20 to May 20: 11 nights, 1,100, in April.
    const stay = spend('3000.00', '2026-04-20', '2026-05-20')

    expect((await getBalance(deps('15000.00', [stay]), april15))?.monthLeft).toBe(1_390_000)
  })

  it('is null when the month has no budget', async () => {
    expect(await getBalance(deps(null, []), april15)).toBeNull()
  })
})

describe('balanceReply', () => {
  it('gives today and the month on two lines', () => {
    const reply = balanceReply({
      day: { dailyLimit: 68_750, spentToday: 20_000, leftToday: 48_750 },
      monthLeft: 1_080_000,
    })

    expect(reply).toBe('Restam hoje: R$ 487,50\nRestam no mês: R$ 10.800,00')
  })

  it('names an overspent day and an overspent month', () => {
    const reply = balanceReply({
      day: { dailyLimit: -1_000, spentToday: 5_000, leftToday: -6_000 },
      monthLeft: -35_000,
    })

    expect(reply).toBe(
      'Limite de hoje excedido em R$ 60,00; os próximos dias foram reduzidos.\nOrçamento do mês excedido em R$ 350,00',
    )
  })

  it('says no budget is defined when there is none', () => {
    expect(balanceReply(null)).toBe('Nenhum orçamento definido')
  })
})
