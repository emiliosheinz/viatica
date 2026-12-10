import { describe, expect, it } from 'vitest'
import { budgetMonthClosedReply, budgetSetReply, budgetStart } from './budgets.ts'

describe('budgetStart', () => {
  it.each([
    ['no month: the current month', '2026-12-09', null, null, '2026-12-01'],
    ['a later month this year', '2026-03-15', 7, null, '2026-07-01'],
    ['the current month', '2026-12-09', 12, null, '2026-12-01'],
    ['an earlier month: next year', '2026-12-09', 1, null, '2027-01-01'],
    ['a stated year', '2026-12-09', 1, 2026, '2026-01-01'],
    ['a year without a month: the current month', '2026-12-09', null, 2027, '2026-12-01'],
  ])('%s', (_case, today, month, year, expected) => {
    expect(budgetStart(today, month, year)).toBe(expected)
  })
})

describe('budgetSetReply', () => {
  it('names the amount in reais and the starting month in Portuguese', () => {
    expect(budgetSetReply('15000.00', '2027-01-01')).toBe(
      'Orçamento de R$ 15.000,00 por mês a partir de janeiro de 2027.',
    )
  })
})

describe('budgetSetReply with a later budget', () => {
  const next = { monthlyAmount: '12000.00', effectiveFrom: '2027-01-01' }

  it('says "em" for a single month', () => {
    expect(budgetSetReply('15000.00', '2026-12-01', next)).toBe(
      'Orçamento de R$ 15.000,00 em dezembro de 2026; a partir de janeiro de 2027 vale o de R$ 12.000,00.',
    )
  })

  it('names the span for several months', () => {
    expect(budgetSetReply('15000.00', '2026-10-01', next)).toBe(
      'Orçamento de R$ 15.000,00 por mês de outubro de 2026 até dezembro de 2026; a partir de janeiro de 2027 vale o de R$ 12.000,00.',
    )
  })
})

describe('budgetMonthClosedReply', () => {
  it('suggests the current month', () => {
    expect(budgetMonthClosedReply('2026-12')).toContain('a partir de dezembro.')
  })
})
