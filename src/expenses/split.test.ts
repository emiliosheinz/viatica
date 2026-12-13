import { describe, expect, it } from 'vitest'
import { resolveSplit, whoPaysReply } from './split.ts'
import { summarize } from './summary.ts'

const users = [
  { id: 1, name: 'Emilio' },
  { id: 2, name: 'Duda' },
]
const split = (emilio: number) => ({
  effectiveFrom: '2026-12-01',
  shares: [
    { userId: 1, percent: emilio },
    { userId: 2, percent: 100 - emilio },
  ],
})
const month = (emilioCents: number, dudaCents: number, pendingCount = 0) => ({
  month: '2026-12',
  total: emilioCents + dudaCents,
  byUser: [
    { name: 'Duda', cents: dudaCents },
    { name: 'Emilio', cents: emilioCents },
  ].filter((row) => row.cents > 0),
  byCategory: [],
  pendingCount,
})

describe('resolveSplit', () => {
  it('maps the sender and a named person to their shares', () => {
    expect(
      resolveSplit(
        users,
        [
          { person: 'me', percent: 70 },
          { person: 'Duda', percent: 30 },
        ],
        1,
      ),
    ).toEqual({
      shares: [
        { userId: 1, percent: 70 },
        { userId: 2, percent: 30 },
      ],
    })
  })

  it('gives the remainder to the one person left out', () => {
    expect(resolveSplit(users, [{ person: 'me', percent: 60 }], 1)).toEqual({
      shares: [
        { userId: 1, percent: 60 },
        { userId: 2, percent: 40 },
      ],
    })
    expect(resolveSplit(users, [{ person: 'duda', percent: 30 }], 1)).toEqual({
      shares: [
        { userId: 1, percent: 70 },
        { userId: 2, percent: 30 },
      ],
    })
    expect(resolveSplit(users, [{ person: 'me', percent: 100 }], 1)).toEqual({
      shares: [
        { userId: 1, percent: 100 },
        { userId: 2, percent: 0 },
      ],
    })
  })

  it('refuses shares that do not add up to 100', () => {
    expect(
      resolveSplit(
        users,
        [
          { person: 'me', percent: 70 },
          { person: 'Duda', percent: 40 },
        ],
        1,
      ),
    ).toEqual({ error: 'sum', sum: 110 })
    expect(
      resolveSplit(
        users,
        [
          { person: 'me', percent: 20 },
          { person: 'Duda', percent: 30 },
        ],
        1,
      ),
    ).toEqual({ error: 'sum', sum: 50 })
  })

  it('asks who when a person is unnamed, unknown or named twice', () => {
    const unnamed = [
      { person: null, percent: 70 },
      { person: null, percent: 30 },
    ]
    expect(resolveSplit(users, unnamed, 1)).toEqual({ error: 'who' })
    expect(resolveSplit(users, [{ person: 'Ana', percent: 70 }], 1)).toEqual({ error: 'who' })
    expect(
      resolveSplit(
        users,
        [
          { person: 'me', percent: 70 },
          { person: 'Emilio', percent: 30 },
        ],
        1,
      ),
    ).toEqual({ error: 'who' })
    expect(resolveSplit(users, [], 1)).toEqual({ error: 'who' })
    const namesakes = [...users, { id: 3, name: 'Duda Lima' }]
    expect(resolveSplit(namesakes, [{ person: 'Duda', percent: 30 }], 1)).toEqual({
      error: 'who',
    })
  })
})

describe('whoPaysReply', () => {
  it('names the person furthest below their share, with the numbers behind it', () => {
    expect(whoPaysReply(users, split(70), month(100_000, 0))).toBe(
      'Duda paga. Este mês Emilio pagou 100% (R$ 1.000,00) e Duda 0% (R$ 0,00); a divisão é 70/30.',
    )
    expect(whoPaysReply(users, split(50), month(10_000, 30_000))).toBe(
      'Emilio paga. Este mês Emilio pagou 25% (R$ 100,00) e Duda 75% (R$ 300,00); a divisão é 50/50.',
    )
  })

  it('says either can pay when the rounded percentages match the split', () => {
    expect(whoPaysReply(users, split(70), month(70_100, 29_900))).toBe(
      'Qualquer um pode pagar. Este mês Emilio pagou 70% (R$ 701,00) e Duda 30% (R$ 299,00); a divisão é 70/30.',
    )
  })

  it('rounds a half percentage up', () => {
    // 70.5% and 29.5% round to 71% and 30%, so Emilio is no longer on his share.
    expect(whoPaysReply(users, split(70), month(70_500, 29_500))).toBe(
      'Duda paga. Este mês Emilio pagou 71% (R$ 705,00) e Duda 30% (R$ 295,00); a divisão é 70/30.',
    )
  })

  it('says either can pay when nothing was spent this month', () => {
    expect(whoPaysReply(users, split(70), month(0, 0))).toBe(
      'Qualquer um pode pagar. Nenhum gasto neste mês; a divisão é 70/30.',
    )
  })

  it('counts the part of a stay in the month and notes expenses awaiting conversion', () => {
    const summary = summarize(
      [
        {
          userName: 'Duda',
          category: 'lodging',
          baseAmount: '3000.00',
          usageStart: '2026-12-22',
          usageEnd: '2027-01-21',
          conversionStatus: 'converted',
        },
        {
          userName: 'Emilio',
          category: 'food',
          baseAmount: '700.00',
          usageStart: '2026-12-05',
          usageEnd: '2026-12-05',
          conversionStatus: 'converted',
        },
        {
          userName: 'Emilio',
          category: 'food',
          baseAmount: null,
          usageStart: '2026-12-06',
          usageEnd: '2026-12-06',
          conversionStatus: 'pending',
        },
      ],
      '2026-12',
    )
    expect(whoPaysReply(users, split(70), summary)).toBe(
      [
        'Emilio paga. Este mês Emilio pagou 41% (R$ 700,00) e Duda 59% (R$ 1.000,00); a divisão é 70/30.',
        '1 gasto com conversão pendente',
      ].join('\n'),
    )
  })
})
