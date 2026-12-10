import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { createClassifier } from './classify.ts'

function answering(output: unknown) {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: 'text', text: JSON.stringify(output) }],
      finishReason: { unified: 'stop', raw: undefined },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 20, text: 20, reasoning: undefined },
      },
      warnings: [],
    }),
  })
}

const input = {
  text: 'quanto posso gastar no dia 24 de janeiro?',
  now: new Date('2026-12-10T15:00:00Z'),
  timezone: 'America/Sao_Paulo',
}

describe('classify period', () => {
  it('returns the month and day a balance question names', async () => {
    const output = {
      intent: 'GET_BALANCE',
      items: [],
      period: { month: '2027-01', day: '2027-01-24' },
    }
    const classifier = createClassifier({ primary: answering(output), fallback: answering(output) })

    expect(await classifier.classify(input)).toEqual(output)
  })

  it('rejects a month that is not YYYY-MM and uses the fallback', async () => {
    const fallback = { intent: 'GET_SUMMARY', items: [], period: { month: '2027-01' } }
    const classifier = createClassifier({
      primary: answering({ intent: 'GET_SUMMARY', items: [], period: { month: '2027-13' } }),
      fallback: answering(fallback),
    })

    expect(await classifier.classify(input)).toEqual(fallback)
  })
})
