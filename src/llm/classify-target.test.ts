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

const pick: Classification = {
  intent: 'EDIT_EXPENSE',
  items: [],
  changes: { amount: 40 },
  target: { expenseId: 11, candidateIds: [] },
}

describe('classify edit targets', () => {
  it('lists the recent expenses with their ids and returns the picked target', async () => {
    const primary = answering(pick)
    const { classify } = createClassifier({ primary, fallback: answering(pick) })

    const result = await classify({
      text: 'o almoço foi 40',
      now: new Date('2026-12-09T15:00:00Z'),
      timezone: 'America/Sao_Paulo',
      recentExpenses: [
        { id: 11, date: '2026-12-09', description: 'almoço', amount: '15.00', currency: 'BRL' },
      ],
    })

    expect(result).toEqual(pick)
    const prompt = JSON.stringify(primary.doGenerateCalls[0]?.prompt)
    expect(prompt).toContain('Recent expenses:')
    expect(prompt).toContain('#11 2026-12-09 almoço 15.00 BRL')
  })
})
