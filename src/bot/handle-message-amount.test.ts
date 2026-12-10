import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import type { NewExpense, StoredExpense } from '../db/expenses.ts'
import type { PendingRequest } from '../db/pending-requests.ts'
import { AMOUNT_MISSING, EDIT_NOT_APPLIED } from '../expenses/replies.ts'
import type { Classification } from '../llm/classify.ts'
import { createHandleMessage } from './handle-message.ts'

const ana = { id: 1, name: 'Ana' }
const sentAt = 1_765_000_000

const uber = {
  amount: null,
  currency: 'BRL',
  category: 'transport',
  description: 'uber',
  date: null,
} as const
const lunch = { ...uber, amount: 25, category: 'food', description: 'almoço' } as const

function updateWith(
  text: string,
  {
    kind = 'message',
    messageId = 42,
    replyTo,
  }: { kind?: string; messageId?: number; replyTo?: number } = {},
) {
  return {
    update_id: 9,
    [kind]: {
      message_id: messageId,
      date: sentAt,
      chat: { id: -100123, type: 'supergroup' },
      from: { id: 555, is_bot: false },
      text,
      ...(replyTo !== undefined && { reply_to_message: { message_id: replyTo } }),
    },
  }
}

const stored = {
  id: 7,
  userId: ana.id,
  originalAmount: '25.00',
  originalCurrency: 'BRL',
  baseAmount: '25.00',
  exchangeRate: '1',
  conversionStatus: 'converted',
  category: 'transport',
  description: 'uber',
  purchasedAt: new Date(sentAt * 1000),
  usageStart: '2025-12-06',
  usageEnd: '2025-12-06',
  telegramUserMessageId: 42,
  telegramBotMessageId: 700,
  itemIndex: 0,
  deletedAt: null,
  createdAt: new Date(sentAt * 1000),
  updatedAt: new Date(sentAt * 1000),
} as StoredExpense

function setup({
  classification,
  pending,
  existing = [],
}: {
  classification: Classification
  pending?: PendingRequest
  existing?: StoredExpense[]
}) {
  const insertExpenses = vi.fn(async (_rows: NewExpense[]) => {})
  const updateExpense = vi.fn(async () => undefined)
  const sendMessage = vi.fn(
    async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
      messageId: 777,
    }),
  )
  const createPendingRequest = vi.fn(async () => {})
  const deletePendingRequest = vi.fn(async () => {})
  const app = createApp({
    pingDb: async () => {},
    webhookSecret: 's',
    findUser: async () => ana,
    claimUpdate: async () => true,
    releaseUpdate: async () => {},
    handleMessage: createHandleMessage({
      classify: async () => classification,
      getTimezone: async () => 'America/Sao_Paulo',
      setTimezone: async (name) => name,
      setBudget: async (input) => ({
        monthlyAmount: input.amount,
        effectiveFrom: input.effectiveFrom,
      }),
      convert: async (amount) => ({ status: 'converted', baseAmount: amount, rate: 1 }),
      insertExpenses,
      findExpensesByMessage: async () => existing,
      setBotMessageId: async () => {},
      sendMessage,
      createPendingRequest,
      findPendingRequest: async ({ type }) => (pending?.type === type ? pending : undefined),
      deletePendingRequest,
      findExpensesByBotMessage: async () => [],
      updateExpense,
      now: () => new Date((sentAt + 60) * 1000),
    }),
  })
  const post = (body: unknown) =>
    app.request('/telegram/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 's' },
      body: JSON.stringify(body),
    })
  return {
    post,
    insertExpenses,
    updateExpense,
    sendMessage,
    createPendingRequest,
    deletePendingRequest,
  }
}

describe('expenses without an amount', () => {
  it('saves nothing and asks for the expense again, before asking for the currency', async () => {
    const s = setup({
      classification: { intent: 'ADD_EXPENSE', items: [lunch, { ...uber, currency: null }] },
    })

    const response = await s.post(updateWith('almoço 25 e peguei um uber'))

    expect(response.status).toBe(200)
    expect(s.insertExpenses).not.toHaveBeenCalled()
    expect(s.createPendingRequest).not.toHaveBeenCalled()
    expect(s.sendMessage).toHaveBeenCalledTimes(1)
    expect(s.sendMessage).toHaveBeenCalledWith({
      chatId: -100123,
      text: AMOUNT_MISSING,
      replyToMessageId: 42,
    })
  })

  it.each([
    ['currency', 'reais'],
    ['dates', '01/02 a 28/02'],
  ] as const)(
    'closes a %s question without saving when the original has no amount',
    async (type, text) => {
      const s = setup({
        classification: { intent: 'ADD_EXPENSE', items: [{ ...uber, currency: null }] },
        pending: {
          id: 3,
          userId: ana.id,
          type,
          originalMessage: 'peguei um uber',
          originalSentAt: new Date(sentAt * 1000),
          telegramBotMessageId: 777,
          payload: null,
          expiresAt: new Date((sentAt + 600) * 1000),
          createdAt: new Date(sentAt * 1000),
        } as PendingRequest,
      })

      await s.post(updateWith(text, { messageId: 43, replyTo: 777 }))

      expect(s.insertExpenses).not.toHaveBeenCalled()
      expect(s.createPendingRequest).not.toHaveBeenCalled()
      expect(s.sendMessage).toHaveBeenCalledWith({
        chatId: -100123,
        text: AMOUNT_MISSING,
        replyToMessageId: 43,
      })
      expect(s.deletePendingRequest).toHaveBeenCalledWith({
        telegramBotMessageId: 777,
        userId: ana.id,
      })
    },
  )

  it('leaves the expense unchanged when its edited message no longer states an amount', async () => {
    const s = setup({
      classification: { intent: 'ADD_EXPENSE', items: [uber] },
      existing: [stored],
    })

    await s.post(updateWith('peguei um uber', { kind: 'edited_message' }))

    expect(s.updateExpense).not.toHaveBeenCalled()
    expect(s.sendMessage).toHaveBeenCalledWith({
      chatId: -100123,
      text: EDIT_NOT_APPLIED,
      replyToMessageId: 42,
    })
  })
})
