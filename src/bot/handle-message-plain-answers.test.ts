import { describe, expect, it, vi } from 'vitest'
import type { StoredExpense } from '../db/expenses.ts'
import type { PendingRequest } from '../db/pending-requests.ts'
import { createHandleMessage } from './handle-message.ts'

const sentAt = new Date('2026-12-09T12:00:00Z')
const minutes = (n: number) => new Date(sentAt.getTime() + n * 60 * 1000)

const request = (overrides: Partial<PendingRequest> = {}): PendingRequest => ({
  id: 1,
  userId: 1,
  type: 'confirm_delete',
  originalMessage: 'apaga o lanche',
  originalSentAt: sentAt,
  telegramBotMessageId: 600,
  expiresAt: minutes(10),
  createdAt: sentAt,
  payload: { expenseIds: [7] },
  ...overrides,
})

const expense = (id: number, description: string, amount: string) =>
  ({
    id,
    description,
    originalAmount: amount,
    originalCurrency: 'BRL',
    usageStart: '2026-12-09',
    usageEnd: '2026-12-09',
    createdAt: sentAt,
    updatedAt: sentAt,
    deletedAt: null,
  }) as unknown as StoredExpense

const rows = [expense(7, 'lanche', '15.00'), expense(8, 'sorvete', '10.00')]

function setup(pending: PendingRequest[], at = sentAt) {
  const softDeleted: number[][] = []
  const created: unknown[] = []
  const expiredTypes: unknown[] = []
  const sendMessage = vi.fn(async (_input: { text: string }) => ({ messageId: 777 }))
  const classify = vi.fn(async () => ({ intent: 'OTHER', items: [] }))
  const handle = createHandleMessage({
    now: () => at,
    classify,
    getTimezone: async () => 'America/Sao_Paulo',
    findExpensesByMessage: async () => [],
    sendMessage,
    createPendingRequest: async (row: unknown) => {
      created.push(row)
    },
    findPendingRequest: async () => undefined,
    findLatestPendingRequest: async (query: { userId: number; type?: string; at: Date }) =>
      [...pending]
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .find(
          (p) =>
            p.userId === query.userId &&
            (query.type === undefined || p.type === query.type) &&
            query.at < p.expiresAt,
        ),
    deletePendingRequest: async () => {},
    expirePendingRequestsOfType: async (query: unknown) => {
      expiredTypes.push(query)
    },
    softDeleteExpenses: async (ids: number[]) => {
      softDeleted.push(ids)
    },
    findLiveExpensesByIds: async (ids: number[]) => rows.filter((row) => ids.includes(row.id)),
    findLatestExpenses: async () => rows,
  } as unknown as Parameters<typeof createHandleMessage>[0])
  const send = (text: string) =>
    handle({
      user: { id: 1 },
      message: { kind: 'new', messageId: 42, chatId: -1, text, sentAt: at },
    } as unknown as Parameters<typeof handle>[0])
  return { send, softDeleted, created, expiredTypes, sendMessage }
}

describe('plain answers', () => {
  it('names what a plain sim deleted', async () => {
    const { send, softDeleted, sendMessage } = setup([request()])
    await send('sim')
    expect(softDeleted).toEqual([[7]])
    expect(sendMessage.mock.calls[0]?.[0].text).toBe('Apagado: lanche (R$ 15,00)')
  })

  it('ignores a plain sim more than 2 minutes after the question', async () => {
    const { send, softDeleted } = setup([request()], minutes(3))
    await send('sim')
    expect(softDeleted).toEqual([])
  })

  it('does not take a plain sim when the latest open request is another type', async () => {
    const { send, softDeleted } = setup(
      [
        request(),
        request({ id: 2, type: 'currency', telegramBotMessageId: 601, createdAt: minutes(1) }),
      ],
      minutes(1),
    )
    await send('sim')
    expect(softDeleted).toEqual([])
  })

  it('expires older delete questions when asking a new one', async () => {
    const { send, expiredTypes, created } = setup([
      request({
        type: 'choose_expense',
        payload: { candidateIds: [7, 8], action: 'delete', changes: null },
      }),
    ])
    await send('1')
    expect(expiredTypes).toEqual([{ userId: 1, type: 'confirm_delete', at: sentAt }])
    expect(created).toHaveLength(1)
  })
})

describe('plain number for a choose question', () => {
  const choose = (payload = { candidateIds: [7, 8], action: 'delete', changes: null }) =>
    request({ type: 'choose_expense', payload })

  it('answers with a plain number', async () => {
    const { send, created, sendMessage } = setup([choose()])
    await send('2')
    expect(sendMessage.mock.calls[0]?.[0].text).toBe(
      'Apagar sorvete (R$ 10,00)? Responda sim ou não.',
    )
    expect(created).toMatchObject([{ type: 'confirm_delete', payload: { expenseIds: [8] } }])
  })

  it('asks again for an out-of-range number and keeps the question open', async () => {
    const { send, created, sendMessage } = setup([choose()])
    await send('5')
    expect(sendMessage.mock.calls[0]?.[0].text).toBe('Responda com um número de 1 a 2.')
    expect(created).toEqual([])
  })
})
