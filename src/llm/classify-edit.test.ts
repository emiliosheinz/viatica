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

const refund: Classification = { intent: 'EDIT_EXPENSE', items: [], changes: { amount: 40 } }
const input = {
  text: 'recebi 10 de volta',
  now: new Date('2026-12-09T15:00:00Z'),
  timezone: 'America/Sao_Paulo',
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('classify edits', () => {
  it('sends the replied expense to the model and returns the changes', async () => {
    const primary = answering(refund)
    const { classify } = createClassifier({ primary, fallback: answering(refund) })

    const result = await classify({
      ...input,
      linkedExpense: { amount: '50.00', currency: 'BRL', category: 'food', description: 'almoço' },
    })

    expect(result).toEqual(refund)
    expect(JSON.stringify(primary.doGenerateCalls[0]?.prompt)).toContain(
      'Replying to expense: 50.00 BRL, food, almoço',
    )
  })

  it('sends no replied expense line without one', async () => {
    const primary = answering(refund)
    const { classify } = createClassifier({ primary, fallback: answering(refund) })

    await classify(input)

    expect(JSON.stringify(primary.doGenerateCalls[0]?.prompt)).not.toContain('Replying to expense')
  })

  it('rejects an edit without changes and changes on another intent', async () => {
    const help: Classification = { intent: 'HELP', items: [] }
    const editWithout = createClassifier({
      primary: answering({ intent: 'EDIT_EXPENSE', items: [] }),
      fallback: answering(help),
    })
    const helpWith = createClassifier({
      primary: answering({ ...help, changes: { amount: 1 } }),
      fallback: answering(help),
    })

    await expect(editWithout.classify(input)).resolves.toEqual(help)
    await expect(helpWith.classify(input)).resolves.toEqual(help)
  })
})
