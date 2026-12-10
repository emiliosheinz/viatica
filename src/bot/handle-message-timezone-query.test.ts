import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import { HELP } from '../expenses/replies.ts'
import type { Classification } from '../llm/classify.ts'
import { createHandleMessage } from './handle-message.ts'

function setup(classification: Classification) {
  const sendMessage = vi.fn(
    async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
      messageId: 777,
    }),
  )
  const classify = vi.fn(async (_input: { users?: string[] }) => classification)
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
  return { post, replies, classify }
}

describe('help commands', () => {
  it.each(['/start', '/start@viatica_bot', '/start hello', '/help@viatica_bot'])(
    'answers %s with HELP without the classifier',
    async (text) => {
      const s = setup({ intent: 'NONE', items: [] })

      await s.post(text)

      expect(s.classify).not.toHaveBeenCalled()
      expect(s.replies()).toEqual([HELP])
    },
  )
})

describe('GET_TIMEZONE', () => {
  it('answers with the current zone and its local time', async () => {
    const s = setup({ intent: 'GET_TIMEZONE', items: [] })

    await s.post('qual fuso horário está configurado?')

    expect(s.replies()).toEqual(['Fuso horário: Europe/Lisbon (12:00 agora).'])
  })
})
