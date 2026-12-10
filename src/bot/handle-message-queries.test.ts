import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import type { StoredExpense } from '../db/expenses.ts'
import type { MonthSummary } from '../expenses/summary.ts'
import type { Classification } from '../llm/classify.ts'
import { createHandleMessage } from './handle-message.ts'

const summary: MonthSummary = {
  month: '2026-12',
  total: 30_000,
  byUser: [
    { name: 'Eduarda', cents: 10_000 },
    { name: 'Emilio', cents: 20_000 },
  ],
  byCategory: [{ category: 'food', cents: 30_000 }],
  pendingCount: 0,
}

const latest = [
  {
    description: 'jantar',
    originalAmount: '60.00',
    originalCurrency: 'BRL',
    usageStart: '2026-12-09',
    userId: 1,
  },
  {
    description: 'ramen',
    originalAmount: '2400.00',
    originalCurrency: 'JPY',
    usageStart: '2026-12-10',
    userId: 2,
  },
] as StoredExpense[]

function setup(classification: Classification) {
  const sendMessage = vi.fn(
    async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
      messageId: 777,
    }),
  )
  const classify = vi.fn(async (_input: { users?: string[] }) => classification)
  const getMonthSummary = vi.fn(async (_now: Date, _month?: string, filter?: unknown) =>
    filter ? { ...summary, total: 10_000 } : summary,
  )
  const app = createApp({
    pingDb: async () => {},
    webhookSecret: 's',
    findUser: async () => ({ id: 1, name: 'Emilio' }),
    claimUpdate: async () => true,
    releaseUpdate: async () => {},
    handleMessage: createHandleMessage({
      classify,
      getTimezone: async () => 'Europe/Lisbon',
      convert: vi.fn(),
      insertExpenses: vi.fn(),
      findExpensesByMessage: async () => [],
      setBotMessageId: vi.fn(),
      sendMessage,
      setTimezone: vi.fn(),
      setBudget: vi.fn(),
      createPendingRequest: vi.fn(),
      findPendingRequest: async () => undefined,
      deletePendingRequest: vi.fn(),
      getMonthSummary,
      listUsers: async () => [
        { id: 1, name: 'Emilio' },
        { id: 2, name: 'Eduarda' },
      ],
      findGroupLatestExpenses: async () => latest,
    }),
  })
  const post = (text: string) =>
    app.request('/telegram/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 's' },
      body: JSON.stringify({
        update_id: 9,
        message: {
          message_id: 42,
          date: 1_796_817_600,
          chat: { id: -100123, type: 'supergroup' },
          from: { id: 555, is_bot: false },
          text,
        },
      }),
    })
  const replies = () => sendMessage.mock.calls.map(([input]) => input.text)
  return { post, replies, classify, getMonthSummary }
}

const summaryWith = (filter: Classification['summaryFilter']): Classification => ({
  intent: 'GET_SUMMARY',
  items: [],
  summaryFilter: filter,
})

describe('filtered questions', () => {
  it('answers how much one person spent this month', async () => {
    const s = setup(summaryWith({ category: null, person: 'Eduarda' }))

    await s.post('quanto a Duda gastou?')

    expect(s.classify.mock.calls[0]?.[0].users).toEqual(['Emilio', 'Eduarda'])
    expect(s.getMonthSummary).toHaveBeenCalledWith(new Date(1_796_817_600 * 1000), undefined, {
      category: null,
      person: 'Eduarda',
    })
    expect(s.replies()).toEqual(['Gastos de Eduarda em dezembro de 2026: R$ 100,00'])
  })

  it('answers how much went to one category this month', async () => {
    const s = setup(summaryWith({ category: 'food', person: null }))

    await s.post('quanto gastamos com comida esse mês?')

    expect(s.replies()).toEqual(['Gastos com alimentação em dezembro de 2026: R$ 100,00'])
  })

  it('narrows the month the question names', async () => {
    const s = setup({
      ...summaryWith({ category: 'food', person: null }),
      period: { month: '2026-11', day: null },
    })

    await s.post('quanto gastamos com comida em novembro?')

    expect(s.getMonthSummary).toHaveBeenCalledWith(new Date(1_796_817_600 * 1000), '2026-11', {
      category: 'food',
      person: null,
    })
  })

  it('ignores a person who is not a user', async () => {
    const s = setup(summaryWith({ category: null, person: 'Fulano' }))

    await s.post('quanto o Fulano gastou?')

    expect(s.getMonthSummary).toHaveBeenCalledWith(new Date(1_796_817_600 * 1000))
    expect(s.replies()[0]).toMatch(/^Resumo de dezembro de 2026/)
  })

  it('lists the latest expenses', async () => {
    const s = setup({ intent: 'LIST_EXPENSES', items: [] })

    await s.post('quais foram os últimos gastos?')

    expect(s.replies()).toEqual([
      'Últimos gastos:\n09/12 · jantar · R$ 60,00\n10/12 · ramen · 2.400,00 JPY · pago por Eduarda',
    ])
  })
})
