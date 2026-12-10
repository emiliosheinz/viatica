import { describe, expect, it } from 'vitest'
import { latestExpensesReply } from './replies.ts'
import { filteredSummaryReply, getMonthSummary, type SummaryRow } from './summary.ts'

const row = (overrides: Partial<SummaryRow>): SummaryRow => ({
  userName: 'Ana',
  category: 'food',
  baseAmount: '10.00',
  usageStart: '2026-04-10',
  usageEnd: '2026-04-10',
  conversionStatus: 'converted',
  ...overrides,
})

const rows = [
  row({ baseAmount: '10.00' }),
  row({ userName: 'Bia', baseAmount: '20.00' }),
  row({ userName: 'Bia', category: 'transport', baseAmount: '40.00' }),
  row({ userName: 'Bia', baseAmount: null, conversionStatus: 'pending' }),
]

const summaryOf = (filter?: Parameters<typeof getMonthSummary>[3]) =>
  getMonthSummary(
    { getTimezone: async () => 'UTC', findMonthExpensesWithAuthor: async () => rows },
    new Date('2026-04-15T12:00:00Z'),
    undefined,
    filter,
  )

describe('filtered month summary', () => {
  it('totals only the person and category asked about', async () => {
    const summary = await summaryOf({ category: 'food', person: 'Bia' })

    expect(summary.total).toBe(2000)
    expect(summary.pendingCount).toBe(1)
    expect(filteredSummaryReply(summary, { category: 'food', person: 'Bia' })).toBe(
      [
        'Gastos de Bia com alimentação em abril de 2026: R$ 20,00',
        '1 gasto com conversão pendente',
      ].join('\n'),
    )
  })

  it('totals one category across people', async () => {
    const filter = { category: 'food', person: null } as const
    expect(filteredSummaryReply(await summaryOf(filter), filter)).toBe(
      ['Gastos com alimentação em abril de 2026: R$ 30,00', '1 gasto com conversão pendente'].join(
        '\n',
      ),
    )
  })

  it('totals everything without a filter', async () => {
    expect((await summaryOf()).total).toBe(7000)
  })
})

describe('latest expenses reply', () => {
  it('lists day, description and amount in the order given', () => {
    expect(
      latestExpensesReply([
        {
          description: 'jantar',
          originalAmount: '60.00',
          originalCurrency: 'BRL',
          usageStart: '2026-12-09',
        },
        {
          description: 'café',
          originalAmount: '4.50',
          originalCurrency: 'EUR',
          usageStart: '2026-12-08',
        },
      ]),
    ).toBe(['Últimos gastos:', '09/12 · jantar · R$ 60,00', '08/12 · café · 4,50 EUR'].join('\n'))
  })

  it('shows a stay as first to last day and the payer when given', () => {
    expect(
      latestExpensesReply([
        {
          description: 'Airbnb Osaka',
          originalAmount: '2000.00',
          originalCurrency: 'BRL',
          usageStart: '2026-12-28',
          usageEnd: '2027-01-22',
        },
        {
          description: 'ramen',
          originalAmount: '2400.00',
          originalCurrency: 'JPY',
          usageStart: '2026-12-10',
          usageEnd: '2026-12-10',
          paidBy: 'Duda',
        },
      ]),
    ).toBe(
      [
        'Últimos gastos:',
        '28/12 a 22/01 · Airbnb Osaka · R$ 2.000,00',
        '10/12 · ramen · 2.400,00 JPY · pago por Duda',
      ].join('\n'),
    )
  })

  it('says so when there are none', () => {
    expect(latestExpensesReply([])).toBe('Nenhum gasto registrado.')
  })
})
