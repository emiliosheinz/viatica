import { describe, expect, it, vi } from 'vitest'
import type { NewExpense, StoredExpense } from '../db/expenses.ts'
import type { PendingRequest } from '../db/pending-requests.ts'
import { DATES_NOT_UNDERSTOOD } from '../expenses/replies.ts'
import type { Classification } from '../llm/classify.ts'
import { createHandleMessage } from './handle-message.ts'

const ana = { id: 1 }
const askedAt = new Date('2025-12-06T05:46:40Z')
const question: PendingRequest = {
  id: 3,
  userId: ana.id,
  type: 'dates',
  originalMessage: 'reservei um Airbnb em Roma para fevereiro, 3000 reais',
  originalSentAt: askedAt,
  telegramBotMessageId: 777,
  expiresAt: new Date(askedAt.getTime() + 600_000),
  createdAt: askedAt,
}
const stay = {
  amount: 3000,
  currency: 'BRL',
  category: 'lodging',
  description: 'Airbnb Roma',
  date: null,
  periodVague: true,
} as const

function setup(answerClassification: Classification) {
  const inserted: NewExpense[][] = []
  const classify = vi.fn(async ({ text }: { text: string }) =>
    text === question.originalMessage
      ? ({ intent: 'ADD_EXPENSE', items: [stay] } as Classification)
      : answerClassification,
  )
  const sendMessage = vi.fn(
    async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
      messageId: 900,
    }),
  )
  const deletePendingRequest = vi.fn(async () => {})
  const handle = createHandleMessage({
    classify,
    getTimezone: async () => 'Europe/Lisbon',
    setTimezone: async (name) => name,
    setBudget: async (input) => ({
      monthlyAmount: input.amount,
      effectiveFrom: input.effectiveFrom,
    }),
    convert: async (amount) => ({ status: 'converted', baseAmount: amount, rate: 1 }),
    insertExpenses: async (rows) => {
      inserted.push(rows)
    },
    findExpensesByMessage: async () =>
      (inserted[0] ?? []).map(
        (row, i) => ({ ...row, id: i + 1, telegramBotMessageId: null }) as StoredExpense,
      ),
    setBotMessageId: async () => {},
    sendMessage,
    createPendingRequest: async () => {},
    findPendingRequest: async (query) =>
      query.telegramBotMessageId === question.telegramBotMessageId &&
      query.userId === question.userId &&
      query.type === question.type &&
      query.at < question.expiresAt
        ? question
        : undefined,
    deletePendingRequest,
    now: () => new Date(askedAt.getTime() + 120_000),
  })
  const answer = (text: string, replyToMessageId: number | null = 777) =>
    handle({
      user: ana,
      message: {
        updateId: 9,
        kind: 'message',
        messageId: 50,
        chatId: -100123,
        telegramUserId: 555,
        text,
        sentAt: new Date(askedAt.getTime() + 120_000),
        ...(replyToMessageId !== null && { replyToMessageId }),
      },
    })
  return { answer, inserted, sendMessage, deletePendingRequest }
}

describe('answering the dates question in words', () => {
  it('saves the expense with the period and closes the question', async () => {
    const s = setup({ intent: 'NONE', items: [] })

    await s.answer('de 1 a 28 de fevereiro')

    expect(s.inserted[0]?.[0]).toMatchObject({ usageStart: '2026-02-01', usageEnd: '2026-02-28' })
    expect(s.deletePendingRequest).toHaveBeenCalledWith({ telegramBotMessageId: 777, userId: 1 })
  })

  it('says the dates were not understood and keeps the question open', async () => {
    const s = setup({ intent: 'NONE', items: [] })

    await s.answer('o mês todo')

    expect(s.inserted).toEqual([])
    expect(s.deletePendingRequest).not.toHaveBeenCalled()
    expect(s.sendMessage).toHaveBeenCalledWith({
      chatId: -100123,
      text: DATES_NOT_UNDERSTOOD,
      replyToMessageId: 50,
    })
  })

  it('stays quiet on an unread message that answers no question', async () => {
    const s = setup({ intent: 'NONE', items: [] })

    await s.answer('o mês todo', null)
    await s.answer('o mês todo', 778)

    expect(s.sendMessage).not.toHaveBeenCalled()
  })

  it('saves an expense of its own sent as a reply, leaving the question open', async () => {
    const s = setup({
      intent: 'ADD_EXPENSE',
      items: [
        {
          amount: 12,
          currency: 'EUR',
          category: 'food',
          description: 'pizza',
          date: null,
        },
      ],
    })

    await s.answer('pizza 12 euros em Roma')

    expect(s.inserted[0]?.[0]).toMatchObject({ description: 'pizza' })
    expect(s.sendMessage.mock.calls[0]?.[0].text).not.toBe(DATES_NOT_UNDERSTOOD)
    expect(s.deletePendingRequest).not.toHaveBeenCalled()
  })
})
