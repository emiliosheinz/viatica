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

const byPerson: Classification = {
  intent: 'GET_SUMMARY',
  items: [],
  summaryFilter: { category: null, person: 'Eduarda' },
}

describe('classify summary questions', () => {
  it('lists the group members and returns the filter the question names', async () => {
    const primary = answering(byPerson)
    const { classify } = createClassifier({ primary, fallback: answering(byPerson) })

    const result = await classify({
      text: 'quanto a Duda gastou?',
      now: new Date('2026-12-10T11:00:00Z'),
      timezone: 'Europe/Lisbon',
      users: ['Emilio', 'Eduarda'],
    })

    expect(result).toEqual(byPerson)
    expect(JSON.stringify(primary.doGenerateCalls[0]?.prompt)).toContain(
      'Group members: Emilio, Eduarda',
    )
  })
})
