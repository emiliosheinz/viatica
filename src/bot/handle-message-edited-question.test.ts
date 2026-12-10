import { describe, expect, it, vi } from 'vitest'
import type { NewExpense } from '../db/expenses.ts'
import type { PendingRequest } from '../db/pending-requests.ts'
import { createHandleMessage } from './handle-message.ts'

const sentAt = new Date('2026-12-09T12:00:00Z')
const minutes = (n: number) => new Date(sentAt.getTime() + n * 60 * 1000)

const question = (overrides: Partial<PendingRequest> = {}): PendingRequest => ({
  id: 1,
  userId: 1,
  type: 'currency',
  originalMessage: 'empanada 5000 pesos',
  originalSentAt: sentAt,
  telegramBotMessageId: 600,
  expiresAt: minutes(10),
  createdAt: sentAt,
  ...overrides,
})

function setup(pending: PendingRequest | undefined, now: Date, none = false) {
  const inserted: NewExpense[][] = []
  const deleted: unknown[] = []
  const stored: unknown[] = []
  const sendMessage = vi.fn(async (_input: { text: string; replyToMessageId?: number }) => ({
    messageId: 777,
  }))
  const classifier = vi.fn(async (_input: { text: string }) => ({
    intent: none ? ('NONE' as const) : ('ADD_EXPENSE' as const),
    items: none
      ? []
      : [
          {
            amount: 5000,
            currency: 'ARS',
            category: 'food' as const,
            description: 'empanada',
            date: null,
            usageStart: null,
            usageEnd: null,
            periodVague: false,
          },
        ],
  }))
  const handle = createHandleMessage({
    now: () => now,
    classify: classifier,
    getTimezone: async () => 'America/Sao_Paulo',
    findExpensesByMessage: async () => stored,
    updateExpense: async () => undefined,
    sendMessage,
    setBotMessageId: async () => {},
    convert: async (amount: number) => ({ status: 'converted', baseAmount: amount / 5, rate: 0.2 }),
    insertExpenses: async (rows: NewExpense[]) => {
      inserted.push(rows)
      stored.push(
        ...rows.map((row, i) => ({
          id: i + 1,
          telegramBotMessageId: null,
          deletedAt: null,
          ...row,
        })),
      )
    },
    createPendingRequest: async () => {},
    findPendingRequest: async () => undefined,
    findPendingRequestsForMessage: async (query: { originalSentAt: Date; at: Date }) =>
      pending &&
      pending.originalSentAt.getTime() === query.originalSentAt.getTime() &&
      query.at < pending.expiresAt
        ? [pending]
        : [],
    deletePendingRequest: async (query: unknown) => {
      deleted.push(query)
    },
  } as unknown as Parameters<typeof createHandleMessage>[0])
  const edit = (text: string) =>
    handle({
      user: { id: 1 },
      message: { kind: 'edited', messageId: 41, chatId: -1, text, sentAt },
    } as unknown as Parameters<typeof handle>[0])
  return { edit, inserted, deleted, sendMessage, classifier }
}

describe('editing the message a question was asked about', () => {
  it('answers an open currency question as a new message and closes it', async () => {
    const s = setup(question(), minutes(3))

    await s.edit('empanada 5000 pesos argentinos')

    expect(s.inserted[0]?.map((row) => row.originalCurrency)).toEqual(['ARS'])
    expect(s.inserted[0]?.[0]?.telegramUserMessageId).toBe(41)
    expect(s.sendMessage.mock.calls[0]?.[0].replyToMessageId).toBe(41)
    expect(s.deleted).toEqual([{ telegramBotMessageId: 600, userId: 1 }])
  })

  it('keeps the question open when the edited text produces nothing', async () => {
    const s = setup(question(), minutes(3), true)

    await s.edit('amor, que horas a gente sai?')

    expect(s.inserted).toEqual([])
    expect(s.deleted).toEqual([])
  })

  it('ignores an edit with no expense and no open question', async () => {
    const s = setup(undefined, minutes(3))

    await s.edit('empanada 5000 pesos argentinos')

    expect(s.inserted).toEqual([])
    expect(s.sendMessage).not.toHaveBeenCalled()
    expect(s.classifier).not.toHaveBeenCalled()
  })

  it('ignores an edit whose question expired', async () => {
    const s = setup(question(), minutes(11))

    await s.edit('empanada 5000 pesos argentinos')

    expect(s.inserted).toEqual([])
    expect(s.sendMessage).not.toHaveBeenCalled()
    expect(s.deleted).toEqual([])
  })
})
