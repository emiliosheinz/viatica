import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { type Classification, createClassifier } from './classify.ts'

const paid: Classification = {
  intent: 'ADD_EXPENSE',
  items: [
    {
      amount: 60,
      currency: 'BRL',
      category: 'food',
      description: 'jantar',
      date: null,
      paidBy: 'Eduarda',
    },
  ],
}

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

describe('classify payer', () => {
  it('lists the group members and returns the payer the model names', async () => {
    const primary = answering(paid)
    const { classify } = createClassifier({ primary, fallback: answering(paid) })

    const result = await classify({
      text: 'a Duda pagou o jantar, 60 reais',
      now: new Date('2026-12-09T15:00:00Z'),
      timezone: 'America/Sao_Paulo',
      users: ['Emilio', 'Eduarda'],
    })

    expect(result).toEqual(paid)
    expect(JSON.stringify(primary.doGenerateCalls[0]?.prompt)).toContain(
      'Group members: Emilio, Eduarda',
    )
  })
})
