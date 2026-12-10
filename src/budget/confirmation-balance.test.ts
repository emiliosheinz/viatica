import { describe, expect, it } from 'vitest'
import type { Allocatable } from './allocation.ts'
import { confirmationBalance } from './daily-limit.ts'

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
// 15,000 budget, 4,000 before today, 1,000 today: today's limit is 11,000 / 16 days = 687.50.
const dinner = spend('1000.00', '2026-04-15')
const overspent = deps('15000.00', [spend('4000.00', '2026-04-01', '2026-04-14'), dinner])

describe('confirmationBalance', () => {
  it('gives today and the month while today is within its limit', async () => {
    const lunch = spend('200.00', '2026-04-15')

    expect(await confirmationBalance(deps('15000.00', [lunch]), [lunch], april15)).toEqual([
      'Restam hoje: R$ 737,50',
      'Restam no mês: R$ 14.800,00',
    ])
  })

  it('names the excess and the new daily limit when the expense counts on today', async () => {
    expect(await confirmationBalance(overspent, [dinner], april15)).toEqual([
      'Limite de hoje excedido em R$ 312,50',
      'Restam no mês: R$ 10.000,00',
      'Novo limite diário até o fim do mês: R$ 666,66',
    ])
  })

  it('leaves out the excess for an expense on another day', async () => {
    expect(await confirmationBalance(overspent, [spend('50.00', '2026-05-03')], april15)).toEqual([
      'Restam no mês: R$ 10.000,00',
      'Novo limite diário até o fim do mês: R$ 666,66',
    ])
  })

  it('gives the new daily limit tomorrow will have when a night is already booked for it', async () => {
    const night = spend('320.00', '2026-04-16')
    const booked = deps('15000.00', [spend('4000.00', '2026-04-01', '2026-04-14'), dinner, night])

    expect(await confirmationBalance(booked, [dinner], april15)).toEqual([
      'Limite de hoje excedido em R$ 332,50',
      'Restam no mês: R$ 9.680,00',
      'Novo limite diário até o fim do mês: R$ 666,66',
    ])
  })

  it('leaves out the excess after a deletion', async () => {
    expect(await confirmationBalance(overspent, [], april15)).toEqual([
      'Restam no mês: R$ 10.000,00',
      'Novo limite diário até o fim do mês: R$ 666,66',
    ])
  })

  it('has no new daily limit on the last day of the month', async () => {
    const last = spend('600.00', '2026-04-30')

    expect(
      await confirmationBalance(
        deps('15000.00', [spend('14500.00', '2026-04-01'), last]),
        [last],
        new Date('2026-04-30T15:00:00Z'),
      ),
    ).toEqual(['Limite de hoje excedido em R$ 100,00', 'Orçamento do mês excedido em R$ 100,00'])
  })

  it('has no new daily limit once the month budget is exceeded', async () => {
    const big = spend('16000.00', '2026-04-15')

    expect(await confirmationBalance(deps('15000.00', [big]), [big], april15)).toEqual([
      'Limite de hoje excedido em R$ 15.062,50',
      'Orçamento do mês excedido em R$ 1.000,00',
    ])
  })

  it('says no budget is defined when there is none', async () => {
    expect(await confirmationBalance(deps(null, []), [dinner], april15)).toEqual([
      'Nenhum orçamento definido',
    ])
  })
})
