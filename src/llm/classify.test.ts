import { MockLanguageModelV4 } from 'ai/test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Classification, createClassifier } from './classify.ts'

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
}

function answering(output: unknown) {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: 'text', text: JSON.stringify(output) }],
      finishReason: { unified: 'stop', raw: undefined },
      usage,
      warnings: [],
    }),
  })
}

function failing() {
  return new MockLanguageModelV4({
    doGenerate: async () => {
      throw new Error('overloaded')
    },
  })
}

// Answers only when aborted, like a provider that never responds in time.
function hanging() {
  return new MockLanguageModelV4({
    doGenerate: ({ abortSignal }) =>
      new Promise((_, reject) => {
        abortSignal?.addEventListener('abort', () => reject(abortSignal.reason))
      }),
  })
}

const twoExpenses: Classification = {
  intent: 'ADD_EXPENSE',
  items: [
    { amount: 50, currency: 'BRL', category: 'food', description: 'almoço', date: null },
    { amount: 20, currency: null, category: 'transport', description: 'uber', date: '2026-12-04' },
  ],
}
const help: Classification = { intent: 'HELP', items: [] }

const input = {
  text: 'almoço 50 reais e uber 20 na sexta',
  // 23:00 on Wednesday Dec 9 in São Paulo, already Thursday in UTC.
  now: new Date('2026-12-10T02:00:00Z'),
  timezone: 'America/Sao_Paulo',
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('classify', () => {
  it('returns the primary model answer without calling the fallback', async () => {
    const fallback = answering(help)
    const { classify } = createClassifier({ primary: answering(twoExpenses), fallback })

    await expect(classify(input)).resolves.toEqual(twoExpenses)
    expect(fallback.doGenerateCalls).toHaveLength(0)
  })

  it("sends the message and the group's local date, weekday and timezone to the model", async () => {
    const primary = answering(help)
    const { classify } = createClassifier({ primary, fallback: answering(help) })

    await classify(input)

    const prompt = JSON.stringify(primary.doGenerateCalls[0]?.prompt)
    expect(prompt).toContain(input.text)
    expect(prompt).toContain('Today: 2026-12-09 (Wednesday) in America/Sao_Paulo')
  })

  it.each([0, -40])('accepts an item amount of %s so the handler can answer it', async (amount) => {
    const out: Classification = {
      intent: 'ADD_EXPENSE',
      items: [{ amount, currency: 'BRL', category: 'food', description: 'almoço', date: null }],
    }
    const fallback = answering(help)
    const { classify } = createClassifier({ primary: answering(out), fallback })

    await expect(classify(input)).resolves.toEqual(out)
    expect(fallback.doGenerateCalls).toHaveLength(0)
  })

  it('uses the fallback once when the primary throws', async () => {
    const primary = failing()
    const fallback = answering(twoExpenses)
    const { classify } = createClassifier({ primary, fallback })

    await expect(classify(input)).resolves.toEqual(twoExpenses)
    expect(primary.doGenerateCalls).toHaveLength(1)
    expect(fallback.doGenerateCalls).toHaveLength(1)
    expect(console.error).toHaveBeenCalledOnce()
  })

  it('aborts a primary that exceeds the timeout and uses the fallback', async () => {
    const { classify } = createClassifier({
      primary: hanging(),
      fallback: answering(help),
      timeoutMs: 20,
    })

    await expect(classify(input)).resolves.toEqual(help)
  })

  it('gives the fallback its own timeout', async () => {
    const { classify } = createClassifier({
      primary: failing(),
      fallback: hanging(),
      timeoutMs: 20,
    })

    await expect(classify(input)).rejects.toThrow()
  })

  it('rejects when both models fail', async () => {
    const { classify } = createClassifier({ primary: failing(), fallback: failing() })

    await expect(classify(input)).rejects.toThrow()
  })

  it.each([
    ['an unknown category', { ...twoExpenses.items[0], category: 'groceries' }],
    ['an amount with fractions of a cent', { ...twoExpenses.items[0], amount: 12.345 }],
    ['an amount above the cap', { ...twoExpenses.items[0], amount: 1_000_000_000 }],
    ['a currency that is not an ISO code', { ...twoExpenses.items[0], currency: 'reais' }],
    ['a date that is not YYYY-MM-DD', { ...twoExpenses.items[0], date: 'friday' }],
  ])('uses the fallback when the primary returns %s', async (_, item) => {
    const fallback = answering(twoExpenses)
    const { classify } = createClassifier({
      primary: answering({ intent: 'ADD_EXPENSE', items: [item] }),
      fallback,
    })

    await expect(classify(input)).resolves.toEqual(twoExpenses)
    expect(fallback.doGenerateCalls).toHaveLength(1)
  })

  it.each([
    ['ADD_EXPENSE with no items', { intent: 'ADD_EXPENSE', items: [] }],
    ['HELP with an item', { intent: 'HELP', items: twoExpenses.items.slice(0, 1) }],
  ])('uses the fallback when the primary returns %s', async (_, output) => {
    const fallback = answering(help)
    const { classify } = createClassifier({ primary: answering(output), fallback })

    await expect(classify(input)).resolves.toEqual(help)
    expect(fallback.doGenerateCalls).toHaveLength(1)
  })

  it('uses the fallback when the primary returns an unknown intent', async () => {
    const { classify } = createClassifier({
      primary: answering({ intent: 'BOOK_FLIGHT', items: [] }),
      fallback: answering(help),
    })

    await expect(classify(input)).resolves.toEqual(help)
  })
})

describe('classify usage periods', () => {
  const stay: Classification = {
    intent: 'ADD_EXPENSE',
    items: [
      {
        amount: 3000,
        currency: 'BRL',
        category: 'lodging',
        description: 'Airbnb',
        date: null,
        usageStart: '2027-04-20',
        usageEnd: '2027-05-20',
        periodVague: false,
      },
    ],
  }

  it('returns the usage period the model extracted', async () => {
    const { classify } = createClassifier({ primary: answering(stay), fallback: answering(help) })

    await expect(classify(input)).resolves.toEqual(stay)
  })

  const staying = (usageStart: string, usageEnd: string): Classification => ({
    ...stay,
    items: [{ ...stay.items[0], usageStart, usageEnd } as Classification['items'][number]],
  })

  it('moves a yearless period the model put in a closed month to the next year', async () => {
    const { classify } = createClassifier({
      primary: answering(staying('2026-02-14', '2026-03-14')),
      fallback: answering(help),
    })

    await expect(
      classify({ ...input, text: 'airbnb 5588 reais de 14/02 até 14/03' }),
    ).resolves.toEqual(staying('2027-02-14', '2027-03-14'))
  })

  it('moves the period when the amount looks like a year', async () => {
    const { classify } = createClassifier({
      primary: answering(staying('2026-02-14', '2026-03-14')),
      fallback: answering(help),
    })

    await expect(
      classify({ ...input, text: 'um airbnb de 2000 reais de 14/02 a 14/03' }),
    ).resolves.toEqual(staying('2027-02-14', '2027-03-14'))
  })

  it('moves a period without an end, leaving the end out', async () => {
    const edit: Classification = {
      intent: 'EDIT_EXPENSE',
      items: [],
      changes: { usageStart: '2026-02-14' },
    }
    const { classify } = createClassifier({ primary: answering(edit), fallback: answering(help) })

    await expect(classify({ ...input, text: 'o voo era 14/02' })).resolves.toEqual({
      ...edit,
      changes: { usageStart: '2027-02-14' },
    })
  })

  it('moves a yearless edit period in a closed month to the next year', async () => {
    const edit: Classification = {
      intent: 'EDIT_EXPENSE',
      items: [],
      changes: { usageStart: '2026-02-14', usageEnd: '2026-03-14' },
    }
    const { classify } = createClassifier({ primary: answering(edit), fallback: answering(help) })

    await expect(classify({ ...input, text: 'era de 14/02 até 14/03' })).resolves.toEqual({
      ...edit,
      changes: { usageStart: '2027-02-14', usageEnd: '2027-03-14' },
    })
  })

  it.each([
    ['a recent day of a closed month', 'airbnb de 05/11 a 07/11', '2026-11-05', '2026-11-07'],
    ['a period of this month', 'airbnb de 01/12 a 03/12', '2026-12-01', '2026-12-03'],
    ['a stated year', 'airbnb de 14/02/26 a 14/03/26', '2026-02-14', '2026-03-14'],
    ['a stated year in full', 'airbnb de 14 a 20 de fevereiro de 2026', '2026-02-14', '2026-02-20'],
    ['a stated year in words', 'airbnb em fevereiro do ano passado', '2026-02-14', '2026-03-14'],
  ])('keeps the period of %s', async (_case, text, usageStart, usageEnd) => {
    const period = staying(usageStart, usageEnd)
    const { classify } = createClassifier({ primary: answering(period), fallback: answering(help) })

    await expect(classify({ ...input, text })).resolves.toEqual(period)
  })

  it('uses the fallback when a usage day is not YYYY-MM-DD', async () => {
    const fallback = answering(help)
    const bad = { ...stay, items: [{ ...stay.items[0], usageStart: '20/04' }] }
    const { classify } = createClassifier({ primary: answering(bad), fallback })

    await expect(classify(input)).resolves.toEqual(help)
  })

  it('asks the model for stays, flights and vague periods', async () => {
    const primary = answering(help)
    const { classify } = createClassifier({ primary, fallback: answering(help) })

    await classify(input)

    const call = JSON.stringify(primary.doGenerateCalls[0])
    expect(call).toContain('usageStart = check-in and usageEnd = check-out')
    expect(call).toContain('usageEnd = the return day of a round trip')
    expect(call).toContain('periodVague')
    expect(call).toContain('null when the message gives no usage days')
    expect(call).toContain('usageEnd the first occurrence on or after usageStart')
  })
})

describe('classify GET_TIMEZONE', () => {
  it('returns the intent the model picked', async () => {
    const getTimezone: Classification = { intent: 'GET_TIMEZONE', items: [] }
    const { classify } = createClassifier({
      primary: answering(getTimezone),
      fallback: answering(help),
    })

    await expect(classify(input)).resolves.toEqual(getTimezone)
  })
})

describe('classify SET_TIMEZONE', () => {
  const setTimezone: Classification = {
    intent: 'SET_TIMEZONE',
    items: [],
    timezone: 'Europe/Lisbon',
  }

  it('returns the timezone the model picked', async () => {
    const { classify } = createClassifier({
      primary: answering(setTimezone),
      fallback: answering(help),
    })

    await expect(classify(input)).resolves.toEqual(setTimezone)
  })

  it.each([
    ['SET_TIMEZONE with no timezone', { intent: 'SET_TIMEZONE', items: [] }],
    ['SET_TIMEZONE with an empty timezone', { ...setTimezone, timezone: ' ' }],
    ['HELP with a timezone', { intent: 'HELP', items: [], timezone: 'Europe/Lisbon' }],
    [
      'GET_TIMEZONE with a timezone',
      { intent: 'GET_TIMEZONE', items: [], timezone: 'Europe/Lisbon' },
    ],
  ])('uses the fallback when the primary returns %s', async (_, output) => {
    const fallback = answering(help)
    const { classify } = createClassifier({ primary: answering(output), fallback })

    await expect(classify(input)).resolves.toEqual(help)
    expect(fallback.doGenerateCalls).toHaveLength(1)
  })
})

describe('classify SET_BUDGET', () => {
  const budget = { amount: 15000, currency: null, month: 1, year: null }
  const setBudget: Classification = { intent: 'SET_BUDGET', items: [], budget }

  it('returns the budget the model extracted', async () => {
    const { classify } = createClassifier({
      primary: answering(setBudget),
      fallback: answering(help),
    })

    await expect(classify(input)).resolves.toEqual(setBudget)
  })

  it('accepts a zero budget so the handler can answer it', async () => {
    const zero: Classification = { ...setBudget, budget: { ...budget, amount: 0 } }
    const { classify } = createClassifier({ primary: answering(zero), fallback: answering(help) })

    await expect(classify(input)).resolves.toEqual(zero)
  })

  it.each([
    ['SET_BUDGET with no budget', { intent: 'SET_BUDGET', items: [] }],
    ['SET_BUDGET with a null budget', { intent: 'SET_BUDGET', items: [], budget: null }],
    ['HELP with a budget', { intent: 'HELP', items: [], budget }],
    ['a month above 12', { ...setBudget, budget: { ...budget, month: 13 } }],
    ['a negative amount', { ...setBudget, budget: { ...budget, amount: -1 } }],
    [
      'a currency that is not an ISO code',
      { ...setBudget, budget: { ...budget, currency: 'reais' } },
    ],
  ])('uses the fallback when the primary returns %s', async (_, output) => {
    const fallback = answering(help)
    const { classify } = createClassifier({ primary: answering(output), fallback })

    await expect(classify(input)).resolves.toEqual(help)
    expect(fallback.doGenerateCalls).toHaveLength(1)
  })
})
