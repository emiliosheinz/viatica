import { describe, expect, it, vi } from 'vitest'
import type { Share, Split } from '../db/splits.ts'
import type { MonthSummary } from '../expenses/summary.ts'
import { summarize } from '../expenses/summary.ts'
import type { Classification } from '../llm/classify.ts'
import { createHandleMessage } from './handle-message.ts'

const EMILIO = 1
const DUDA = 2
const users = [
  { id: EMILIO, name: 'Emilio' },
  { id: DUDA, name: 'Duda' },
]

const split = (emilio: number, effectiveFrom = '2026-12-01'): Split => ({
  effectiveFrom,
  shares: [
    { userId: EMILIO, percent: emilio },
    { userId: DUDA, percent: 100 - emilio },
  ],
})

const splitSet = (
  shares: { person: string | null; percent: number }[],
  month: number | null = null,
  year: number | null = null,
): Classification => ({ intent: 'SET_SPLIT', items: [], split: { shares, month, year } })

function setup({
  classification,
  stored = null,
  summary = summarize([], '2026-12'),
}: {
  classification: Classification
  stored?: Split | null
  summary?: MonthSummary
}) {
  const sendMessage = vi.fn(
    async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
      messageId: 777,
    }),
  )
  let first: Split | undefined
  const setSplit = vi.fn(
    async (input: {
      shares: Share[]
      effectiveFrom: string
      userId: number
      telegramUserMessageId: number
    }) => {
      first ??= { effectiveFrom: input.effectiveFrom, shares: input.shares }
      return first
    },
  )
  const getSplitForMonth = vi.fn(async (_monthStart: string) => stored)
  const getMonthSummary = vi.fn(async (_now: Date) => summary)
  let current = classification
  const handle = createHandleMessage({
    classify: async () => current,
    getTimezone: async () => 'America/Sao_Paulo',
    convert: vi.fn(),
    insertExpenses: vi.fn(),
    findExpensesByMessage: async () => [],
    setBotMessageId: vi.fn(),
    sendMessage,
    setTimezone: vi.fn(),
    setBudget: vi.fn(),
    createPendingRequest: vi.fn(),
    findPendingRequest: async () => undefined,
    deletePendingRequest: vi.fn(),
    listUsers: async () => users,
    setSplit,
    getSplitForMonth,
    findSplitByMessage: async () => first ?? null,
    getMonthSummary,
  })
  const send = (text: string, sender = EMILIO) =>
    handle({
      user: { id: sender },
      message: {
        updateId: 9,
        kind: 'message',
        messageId: 42,
        chatId: -100123,
        telegramUserId: 555,
        text,
        // 13 December 2026, midday in São Paulo.
        sentAt: new Date('2026-12-13T15:00:00Z'),
      },
    })
  const reclassify = (next: Classification) => {
    current = next
  }
  const replies = () => sendMessage.mock.calls.map(([input]) => input.text)
  return { send, reclassify, replies, setSplit, getSplitForMonth, getMonthSummary }
}

describe('setting the split', () => {
  it('saves each person share from the current month and confirms it', async () => {
    const s = setup({
      classification: splitSet([
        { person: 'me', percent: 70 },
        { person: 'Duda', percent: 30 },
      ]),
    })

    await s.send('eu pago 70% e a Duda 30%')

    expect(s.setSplit).toHaveBeenCalledExactlyOnceWith({
      shares: [
        { userId: EMILIO, percent: 70 },
        { userId: DUDA, percent: 30 },
      ],
      effectiveFrom: '2026-12-01',
      userId: EMILIO,
      telegramUserMessageId: 42,
    })
    expect(s.replies()).toEqual(['Divisão a partir de dezembro de 2026: Emilio 70%, Duda 30%.'])
  })

  it('starts in the month the message names, a past month without a year being next year', async () => {
    const january = setup({
      classification: splitSet(
        [
          { person: 'me', percent: 60 },
          { person: 'Duda', percent: 40 },
        ],
        1,
      ),
    })
    await january.send('a partir de janeiro, eu pago 60% e a Duda 40%')
    expect(january.setSplit.mock.calls[0]?.[0].effectiveFrom).toBe('2027-01-01')
    expect(january.replies()).toEqual([
      'Divisão a partir de janeiro de 2027: Emilio 60%, Duda 40%.',
    ])

    const november = setup({ classification: splitSet([{ person: 'me', percent: 60 }], 11) })
    await november.send('a partir de novembro, eu pago 60%')
    expect(november.setSplit.mock.calls[0]?.[0].effectiveFrom).toBe('2027-11-01')
  })

  it('gives the other person the remainder of a single share', async () => {
    const s = setup({ classification: splitSet([{ person: 'me', percent: 60 }]) })

    await s.send('eu pago 60%')

    expect(s.replies()).toEqual(['Divisão a partir de dezembro de 2026: Emilio 60%, Duda 40%.'])
  })

  it('saves nothing when the shares do not add up to 100', async () => {
    const s = setup({
      classification: splitSet([
        { person: 'me', percent: 70 },
        { person: 'Duda', percent: 40 },
      ]),
    })

    await s.send('eu pago 70% e a Duda 40%')

    expect(s.setSplit).not.toHaveBeenCalled()
    expect(s.replies()).toEqual(['As partes precisam somar 100% (somam 110%). Nada foi salvo.'])
  })

  it('asks who pays each share when the split names nobody, naming the other person', async () => {
    const shares = [
      { person: null, percent: 70 },
      { person: null, percent: 30 },
    ]
    const fromEmilio = setup({ classification: splitSet(shares) })
    await fromEmilio.send('divisão 70/30')
    const fromDuda = setup({ classification: splitSet(shares) })
    await fromDuda.send('divisão 70/30', DUDA)

    expect(fromEmilio.setSplit).not.toHaveBeenCalled()
    expect(fromEmilio.replies()).toEqual([
      'Quem paga cada parte? Envie com os nomes, ex.: eu pago 70% e Duda 30%.',
    ])
    expect(fromDuda.replies()).toEqual([
      'Quem paga cada parte? Envie com os nomes, ex.: eu pago 70% e Emilio 30%.',
    ])
  })

  it('refuses a split starting before the current month', async () => {
    const s = setup({ classification: splitSet([{ person: 'me', percent: 60 }], 11, 2026) })

    await s.send('a partir de novembro de 2026, eu pago 60% e a Duda 40%')

    expect(s.setSplit).not.toHaveBeenCalled()
    expect(s.replies()).toEqual([
      'Não dá para mudar a divisão de meses já fechados. Envie a partir deste mês, ex.: eu pago 70% e Duda 30%.',
    ])
  })

  it('confirms a redelivered message with the split it stored first', async () => {
    const s = setup({ classification: splitSet([{ person: 'me', percent: 70 }]) })

    await s.send('eu pago 70% e a Duda 30%')
    s.reclassify(splitSet([{ person: 'me', percent: 60 }], 2))
    await s.send('eu pago 70% e a Duda 30%')

    const [first, second] = s.replies()
    expect(first).toBe('Divisão a partir de dezembro de 2026: Emilio 70%, Duda 30%.')
    expect(second).toBe(first)
  })
})

describe('a redelivered split message', () => {
  it.each([
    [
      'shares that no longer add up',
      splitSet([
        { person: 'me', percent: 70 },
        { person: 'Duda', percent: 40 },
      ]),
    ],
    ['a split without names', splitSet([{ person: null, percent: 70 }])],
    ['another intent', { intent: 'WHO_PAYS', items: [] } as Classification],
  ])('confirms the stored split when the model now reads %s', async (_, next) => {
    const s = setup({ classification: splitSet([{ person: 'me', percent: 70 }]) })

    await s.send('eu pago 70% e a Duda 30%')
    s.reclassify(next)
    await s.send('eu pago 70% e a Duda 30%')

    expect(s.setSplit).toHaveBeenCalledOnce()
    expect(s.replies()).toEqual([
      'Divisão a partir de dezembro de 2026: Emilio 70%, Duda 30%.',
      'Divisão a partir de dezembro de 2026: Emilio 70%, Duda 30%.',
    ])
  })
})

describe('asking for the split', () => {
  it('shows the current month split', async () => {
    const s = setup({ classification: { intent: 'GET_SPLIT', items: [] }, stored: split(70) })

    await s.send('qual a divisão?')

    expect(s.getSplitForMonth).toHaveBeenCalledExactlyOnceWith('2026-12-01')
    expect(s.replies()).toEqual(['Divisão: Emilio 70%, Duda 30%.'])
  })

  it.each([
    ['qual a divisão?', 'GET_SPLIT'],
    ['quem paga?', 'WHO_PAYS'],
  ] as const)('asks for a split when none is set: %s', async (text, intent) => {
    const s = setup({ classification: { intent, items: [] } })

    await s.send(text)

    expect(s.getMonthSummary).not.toHaveBeenCalled()
    expect(s.replies()).toEqual([
      'Ainda não há divisão definida. Envie, ex.: eu pago 70% e Duda 30%.',
    ])
  })
})

describe('quem paga', () => {
  it('names who pays next from this month figures', async () => {
    const s = setup({
      classification: { intent: 'WHO_PAYS', items: [] },
      stored: split(70),
      summary: summarize(
        [
          {
            userName: 'Emilio',
            category: 'food',
            baseAmount: '1000.00',
            usageStart: '2026-12-05',
            usageEnd: '2026-12-05',
            conversionStatus: 'converted',
          },
        ],
        '2026-12',
      ),
    })

    await s.send('quem paga?')

    expect(s.getMonthSummary).toHaveBeenCalledExactlyOnceWith(new Date('2026-12-13T15:00:00Z'))
    expect(s.replies()).toEqual([
      'Duda paga. Este mês Emilio pagou 100% (R$ 1.000,00) e Duda 0% (R$ 0,00); a divisão é 70/30.',
    ])
  })
})

describe('help', () => {
  it('shows how to set the split and ask who pays', async () => {
    const s = setup({ classification: { intent: 'HELP', items: [] } })

    await s.send('/help')

    expect(s.replies()[0]?.split('\n')).toContain('Divisão: eu pago 70% e a Duda 30% · quem paga?')
  })
})
