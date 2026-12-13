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
  text: 'eu pago 70% e a Duda 30%',
  now: new Date('2026-12-13T15:00:00Z'),
  timezone: 'America/Sao_Paulo',
}

const valid = {
  intent: 'SET_SPLIT',
  items: [],
  split: {
    shares: [
      { person: 'me', percent: 70 },
      { person: 'Duda', percent: 30 },
    ],
    month: null,
    year: null,
  },
}

describe('classify split', () => {
  it('returns the shares a split states', async () => {
    const classifier = createClassifier({ primary: answering(valid), fallback: answering(valid) })

    expect(await classifier.classify(input)).toEqual(valid)
  })

  it.each([
    ['a split intent without a split', { intent: 'SET_SPLIT', items: [] }],
    ['a split on another intent', { ...valid, intent: 'WHO_PAYS' }],
    [
      'a share above 100',
      { ...valid, split: { ...valid.split, shares: [{ person: 'me', percent: 101 }] } },
    ],
    [
      'a fractional share',
      { ...valid, split: { ...valid.split, shares: [{ person: 'me', percent: 70.5 }] } },
    ],
  ])('uses the fallback for %s', async (_, primary) => {
    const classifier = createClassifier({ primary: answering(primary), fallback: answering(valid) })

    expect(await classifier.classify(input)).toEqual(valid)
  })
})
