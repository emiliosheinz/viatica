import { describe, expect, it, vi } from 'vitest'
import type { Classification } from '../llm/classify.ts'
import { createHandleMessage } from './handle-message.ts'

const message = {
  kind: 'message' as const,
  updateId: 9,
  telegramUserId: 555,
  messageId: 42,
  chatId: -100123,
  text: 'nosso orçamento é 15 mil',
  sentAt: new Date('2026-12-09T12:00:00Z'),
}

function setup(
  budget: { month: number | null; year: number | null },
  next?: { monthlyAmount: string; effectiveFrom: string } | null,
) {
  const saved: { effectiveFrom: string }[] = []
  const sendMessage = vi.fn(async (_input: { text: string }) => ({ messageId: 777 }))
  const handle = createHandleMessage({
    now: () => message.sentAt,
    classify: async () =>
      ({
        intent: 'SET_BUDGET',
        items: [],
        budget: { amount: 15000, currency: null, ...budget },
      }) as Classification,
    getTimezone: async () => 'America/Sao_Paulo',
    findExpensesByMessage: async () => [],
    setBudget: async (input: { amount: string; effectiveFrom: string }) => {
      saved.push(input)
      return { monthlyAmount: input.amount, effectiveFrom: input.effectiveFrom }
    },
    ...(next !== undefined && { findNextBudget: async () => next }),
    sendMessage,
  } as unknown as Parameters<typeof createHandleMessage>[0])
  return {
    run: async () => {
      await handle({ user: { id: 1 }, message })
      return sendMessage.mock.calls[0]?.[0].text
    },
    saved,
  }
}

describe('SET_BUDGET start month', () => {
  it('refuses a closed month and saves nothing', async () => {
    const s = setup({ month: 10, year: 2026 })
    expect(await s.run()).toContain('Não dá para mudar o orçamento de meses já fechados')
    expect(s.saved).toEqual([])
  })

  it('names the single month when a later budget takes over', async () => {
    const s = setup(
      { month: null, year: null },
      { monthlyAmount: '12000.00', effectiveFrom: '2027-01-01' },
    )
    expect(await s.run()).toBe(
      'Orçamento de R$ 15.000,00 em dezembro de 2026; a partir de janeiro de 2027 vale o de R$ 12.000,00.',
    )
  })

  it('names the span when the later budget starts months after', async () => {
    const s = setup(
      { month: null, year: null },
      { monthlyAmount: '12000.00', effectiveFrom: '2027-03-01' },
    )
    expect(await s.run()).toBe(
      'Orçamento de R$ 15.000,00 por mês de dezembro de 2026 até fevereiro de 2027; a partir de março de 2027 vale o de R$ 12.000,00.',
    )
  })

  it('keeps the plain reply with no later budget', async () => {
    const s = setup({ month: null, year: null }, null)
    expect(await s.run()).toBe('Orçamento de R$ 15.000,00 por mês a partir de dezembro de 2026.')
  })
})
