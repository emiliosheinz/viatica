import { describe, expect, it, vi } from 'vitest'
import { getMonthSummary, type SummaryRow, summarize, summaryReply } from './summary.ts'

function row(overrides: Partial<SummaryRow> = {}): SummaryRow {
  return {
    userName: 'Ana',
    category: 'food',
    baseAmount: '100.00',
    usageStart: '2026-04-10',
    usageEnd: '2026-04-10',
    conversionStatus: 'converted',
    ...overrides,
  }
}

describe('summarize', () => {
  it('splits the month total by person and by category, each adding up to the total', () => {
    const summary = summarize(
      [
        row({ userName: 'Bruno', category: 'food', baseAmount: '250.00' }),
        row({ userName: 'Ana', category: 'lodging', baseAmount: '1000.00' }),
        row({ userName: 'Ana', category: 'food', baseAmount: '0.01' }),
      ],
      '2026-04',
    )

    expect(summary.total).toBe(125_001)
    expect(summary.byUser).toEqual([
      { name: 'Ana', cents: 100_001 },
      { name: 'Bruno', cents: 25_000 },
    ])
    expect(summary.byCategory).toEqual([
      { category: 'food', cents: 25_001 },
      { category: 'lodging', cents: 100_000 },
    ])
  })

  it('counts only the nights of a stay that fall in the month', () => {
    const stay = row({
      category: 'lodging',
      baseAmount: '3000.00',
      usageStart: '2026-04-20',
      usageEnd: '2026-05-20',
    })

    expect(summarize([stay], '2026-04').total).toBe(110_000)
    expect(summarize([stay], '2026-05').total).toBe(190_000)
  })

  it('adds nothing for pending expenses and counts them', () => {
    const summary = summarize(
      [
        row({ baseAmount: '50.00' }),
        row({ userName: 'Bruno', baseAmount: null, conversionStatus: 'pending' }),
        row({ userName: 'Bruno', baseAmount: null, conversionStatus: 'pending' }),
      ],
      '2026-04',
    )

    expect(summary).toEqual({
      month: '2026-04',
      total: 5000,
      byUser: [{ name: 'Ana', cents: 5000 }],
      byCategory: [{ category: 'food', cents: 5000 }],
      pendingCount: 2,
    })
  })

  it('lists categories in the fixed order and people by name', () => {
    const summary = summarize(
      [
        row({ userName: 'Érica', category: 'other' }),
        row({ userName: 'Zeca', category: 'transport' }),
        row({ userName: 'Ana', category: 'food' }),
      ],
      '2026-04',
    )

    expect(summary.byCategory.map((c) => c.category)).toEqual(['food', 'transport', 'other'])
    expect(summary.byUser.map((u) => u.name)).toEqual(['Ana', 'Érica', 'Zeca'])
  })

  it('has no totals for a month without rows', () => {
    expect(summarize([], '2026-04')).toEqual({
      month: '2026-04',
      total: 0,
      byUser: [],
      byCategory: [],
      pendingCount: 0,
    })
  })
})

describe('summaryReply', () => {
  const base = {
    month: '2026-04',
    total: 125_000,
    byUser: [
      { name: 'Ana', cents: 100_000 },
      { name: 'Bruno', cents: 25_000 },
    ],
    byCategory: [
      { category: 'food', cents: 25_000 },
      { category: 'lodging', cents: 100_000 },
    ],
    pendingCount: 0,
  } as const

  it('formats the month, total, people and categories', () => {
    expect(
      summaryReply({ ...base, byUser: [...base.byUser], byCategory: [...base.byCategory] }),
    ).toBe(
      [
        'Resumo de abril de 2026',
        'Total: R$ 1.250,00',
        'Por pessoa:',
        'Ana: R$ 1.000,00',
        'Bruno: R$ 250,00',
        'Por categoria:',
        'alimentação: R$ 250,00',
        'hospedagem: R$ 1.000,00',
      ].join('\n'),
    )
  })

  it('adds the pending line, singular for one expense', () => {
    const text = (pendingCount: number) =>
      summaryReply({
        ...base,
        byUser: [...base.byUser],
        byCategory: [...base.byCategory],
        pendingCount,
      })

    expect(text(1).split('\n').at(-1)).toBe('1 gasto com conversão pendente')
    expect(text(3).split('\n').at(-1)).toBe('3 gastos com conversão pendente')
  })

  it('says there is nothing when no amount and no pending expense exist', () => {
    const empty = { month: '2026-04', total: 0, byUser: [], byCategory: [], pendingCount: 0 }

    expect(summaryReply(empty)).toBe('Nenhum gasto neste mês.')
  })

  it('still shows the pending count when only pending expenses exist', () => {
    const onlyPending = { month: '2026-04', total: 0, byUser: [], byCategory: [], pendingCount: 2 }

    expect(summaryReply(onlyPending)).toBe(
      ['Resumo de abril de 2026', 'Total: R$ 0,00', '2 gastos com conversão pendente'].join('\n'),
    )
  })
})

describe('getMonthSummary', () => {
  it('summarizes the month of the local day, not the UTC one', async () => {
    const findMonthExpensesWithAuthor = vi.fn(async (_start: string, _end: string) => [
      row({ baseAmount: '80.00' }),
    ])

    const summary = await getMonthSummary(
      { getTimezone: async () => 'America/Sao_Paulo', findMonthExpensesWithAuthor },
      new Date('2026-05-01T02:00:00Z'),
    )

    expect(findMonthExpensesWithAuthor).toHaveBeenCalledWith('2026-04-01', '2026-04-30')
    expect(summary.month).toBe('2026-04')
    expect(summary.total).toBe(8000)
  })
})
