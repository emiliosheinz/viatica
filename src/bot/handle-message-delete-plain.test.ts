import { describe, expect, it, vi } from 'vitest'
import type { PendingRequest } from '../db/pending-requests.ts'
import { createHandleMessage } from './handle-message.ts'

const sentAt = new Date('2026-12-09T12:00:00Z')
const questionId = 600

const request = (overrides: Partial<PendingRequest> = {}): PendingRequest => ({
  id: 1,
  userId: 1,
  type: 'confirm_delete',
  originalMessage: 'apaga isso',
  originalSentAt: sentAt,
  telegramBotMessageId: questionId,
  expiresAt: new Date(sentAt.getTime() + 10 * 60 * 1000),
  createdAt: sentAt,
  payload: { expenseIds: [7] },
  ...overrides,
})

function setup(pending: PendingRequest[]) {
  const softDeleted: number[][] = []
  const closed: unknown[] = []
  const sendMessage = vi.fn(async (_input: { text: string }) => ({ messageId: 777 }))
  const classify = vi.fn()
  const handle = createHandleMessage({
    now: () => sentAt,
    classify,
    getTimezone: async () => 'America/Sao_Paulo',
    findExpensesByMessage: async () => [],
    sendMessage,
    createPendingRequest: async () => {},
    findPendingRequest: async () => undefined,
    findLatestPendingRequest: async (query: { userId: number; type?: string; at: Date }) =>
      pending.find(
        (p) =>
          p.userId === query.userId &&
          (query.type === undefined || p.type === query.type) &&
          query.at < p.expiresAt,
      ),
    deletePendingRequest: async (query: unknown) => {
      closed.push(query)
    },
    softDeleteExpenses: async (ids: number[]) => {
      softDeleted.push(ids)
    },
  } as unknown as Parameters<typeof createHandleMessage>[0])
  const send = (text: string, userId = 1) =>
    handle({
      user: { id: userId },
      message: { kind: 'new', messageId: 42, chatId: -1, text, sentAt },
    } as unknown as Parameters<typeof handle>[0])
  return { send, softDeleted, closed, sendMessage, classify }
}

describe('answering a delete question with a plain message', () => {
  it("deletes on a plain 'sim' and closes the question", async () => {
    const { send, softDeleted, closed } = setup([request()])
    await send('sim')
    expect(softDeleted).toEqual([[7]])
    expect(closed).toEqual([{ telegramBotMessageId: questionId, userId: 1 }])
  })

  it("keeps the expense on a plain 'não'", async () => {
    const { send, softDeleted, closed } = setup([request()])
    await send('não')
    expect(softDeleted).toEqual([])
    expect(closed).toHaveLength(1)
  })

  it('ignores a plain yes from someone without an open question', async () => {
    const { send, softDeleted, classify } = setup([request()])
    classify.mockResolvedValue({ intent: 'OTHER', items: [] })
    await send('sim', 2)
    expect(softDeleted).toEqual([])
  })

  it('does not re-ask on other plain text', async () => {
    const { send, softDeleted, closed, classify } = setup([request()])
    classify.mockResolvedValue({ intent: 'OTHER', items: [] })
    await send('bom dia')
    expect(softDeleted).toEqual([])
    expect(closed).toEqual([])
  })

  it('ignores an expired question', async () => {
    const { send, softDeleted } = setup([request({ expiresAt: new Date(sentAt.getTime() - 1) })])
    await send('sim')
    expect(softDeleted).toEqual([])
  })
})
