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

const help: Classification = { intent: 'HELP', items: [] }
const input = {
  text: 'Passagem JP 1200 reais dia 15/01 vamos ficar uns 3 meses',
  now: new Date('2026-12-10T15:00:00Z'),
  timezone: 'America/Sao_Paulo',
}
const flight: Classification = {
  intent: 'ADD_EXPENSE',
  items: [
    {
      amount: 1200,
      currency: 'BRL',
      category: 'transport',
      description: 'passagem JP',
      date: null,
      usageStart: '2027-01-15',
      usageEnd: null,
      flight: true,
      duration: { count: 3, unit: 'month' },
    },
  ],
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('classify flights', () => {
  it('returns the flight and the stay length the model read', async () => {
    const { classify } = createClassifier({ primary: answering(flight), fallback: answering(help) })

    await expect(classify(input)).resolves.toEqual(flight)
  })

  it('uses the fallback when the stay length has an unknown unit', async () => {
    const bad = {
      ...flight,
      items: [{ ...flight.items[0], duration: { count: 3, unit: 'fortnight' } }],
    }
    const { classify } = createClassifier({ primary: answering(bad), fallback: answering(help) })

    await expect(classify(input)).resolves.toEqual(help)
  })

  it('accepts a stay length as the change of an edit', async () => {
    const edit: Classification = {
      intent: 'EDIT_EXPENSE',
      items: [],
      changes: { duration: { count: 2, unit: 'month' } },
    }
    const { classify } = createClassifier({ primary: answering(edit), fallback: answering(help) })

    await expect(classify(input)).resolves.toEqual(edit)
  })

  it('tells the model how flights, their stay and their extras are read', async () => {
    const primary = answering(help)
    const { classify } = createClassifier({ primary, fallback: answering(help) })

    await classify(input)

    const call = JSON.stringify(primary.doGenerateCalls[0])
    expect(call).toContain('usageStart = the outbound day and usageEnd = the return day')
    expect(call).toContain('flight: true only when the item is an air ticket itself')
    expect(call).toContain('flight extras (baggage, seat, travel insurance, fees)')
    expect(call).toContain('never compute an end date from it')
    expect(call).toContain("the outbound flight's usageEnd is the return flight's day")
    expect(call).toContain('a new length of the stay counted from its start')
  })
})
