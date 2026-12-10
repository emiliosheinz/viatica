import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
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

const noAmount: Classification = {
  intent: 'ADD_EXPENSE',
  items: [{ amount: null, currency: null, category: 'transport', description: 'uber', date: null }],
}

describe('classify amounts', () => {
  it('returns an item without an amount instead of falling back', async () => {
    const primary = answering(noAmount)
    const fallback = answering({ intent: 'NONE', items: [] })
    const { classify } = createClassifier({ primary, fallback })

    const result = await classify({
      text: 'peguei um uber',
      now: new Date('2026-12-10T11:00:00Z'),
      timezone: 'America/Sao_Paulo',
    })

    expect(result).toEqual(noAmount)
    expect(fallback.doGenerateCalls).toHaveLength(0)
    const instructions = JSON.stringify(primary.doGenerateCalls[0]?.prompt)
    expect(instructions).toContain('null when the message states no amount')
  })
})
