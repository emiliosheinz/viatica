import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import type { MonthSummary } from '../expenses/summary.ts'
import { createHandleMessage } from './handle-message.ts'

const summary: MonthSummary = {
  month: '2026-04',
  total: 25_000,
  byUser: [{ name: 'Ana', cents: 25_000 }],
  byCategory: [{ category: 'food', cents: 25_000 }],
  pendingCount: 0,
}

function setup(withSummary: boolean) {
  const sendMessage = vi.fn(
    async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
      messageId: 777,
    }),
  )
  const getMonthSummary = vi.fn(async (_now: Date) => summary)
  const app = createApp({
    pingDb: async () => {},
    webhookSecret: 's',
    findUser: async () => ({ id: 1, name: 'Ana' }),
    claimUpdate: async () => true,
    releaseUpdate: async () => {},
    handleMessage: createHandleMessage({
      classify: async () => ({ intent: 'GET_SUMMARY', items: [] }),
      getTimezone: async () => 'Asia/Tokyo',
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
      ...(withSummary && { getMonthSummary }),
    }),
  })
  const post = () =>
    app.request('/telegram/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 's' },
      body: JSON.stringify({
        update_id: 9,
        message: {
          message_id: 42,
          date: 1_765_000_000,
          chat: { id: -100123, type: 'supergroup' },
          from: { id: 555, is_bot: false },
          text: 'resumo do mês',
        },
      }),
    })
  return { post, sendMessage, getMonthSummary }
}

describe('summary request', () => {
  it('replies to the asking message with the month summary', async () => {
    const s = setup(true)

    const response = await s.post()

    expect(response.status).toBe(200)
    expect(s.sendMessage).toHaveBeenCalledExactlyOnceWith({
      chatId: -100123,
      text: [
        'Resumo de abril de 2026',
        'Total: R$ 250,00',
        'Por pessoa:',
        'Ana: R$ 250,00',
        'Por categoria:',
        'alimentação: R$ 250,00',
      ].join('\n'),
      replyToMessageId: 42,
    })
    // The month is the one the message was sent in, not the one it is processed in.
    expect(s.getMonthSummary).toHaveBeenCalledWith(new Date(1_765_000_000 * 1000))
  })

  it('sends nothing when no summary source is wired', async () => {
    const s = setup(false)

    await s.post()

    expect(s.sendMessage).not.toHaveBeenCalled()
  })
})
