import { describe, expect, it, vi } from 'vitest'
import type { StoredExpense } from '../db/expenses.ts'
import type { NewPendingRequest } from '../db/pending-requests.ts'
import { EDIT_NOT_APPLIED } from '../expenses/replies.ts'
import type { Classification } from '../llm/classify.ts'
import { createHandleMessage } from './handle-message.ts'

const sentAt = new Date('2026-12-09T12:00:00Z')
const now = new Date(sentAt.getTime() + 2000)

const row = (overrides: Partial<StoredExpense>): StoredExpense => ({
  id: 7,
  userId: 1,
  originalAmount: '3.50',
  originalCurrency: 'EUR',
  baseAmount: '21.00',
  exchangeRate: '6',
  conversionStatus: 'converted',
  category: 'food',
  description: 'café',
  purchasedAt: sentAt,
  usageStart: '2026-12-09',
  usageEnd: '2026-12-09',
  telegramUserMessageId: 41,
  telegramBotMessageId: 500,
  itemIndex: 0,
  deletedAt: null,
  createdAt: sentAt,
  updatedAt: sentAt,
  ...overrides,
})

const mercado = row({
  id: 8,
  description: 'mercado',
  originalAmount: '40.00',
  originalCurrency: 'BRL',
})
const farmacia = row({
  id: 9,
  description: 'farmácia',
  originalAmount: '25.00',
  originalCurrency: 'BRL',
  itemIndex: 1,
})

function setup(existing: StoredExpense[], classification: Classification) {
  const created: NewPendingRequest[] = []
  const softDeleted: number[][] = []
  const sendMessage = vi.fn(async (_input: { text: string; replyToMessageId?: number }) => ({
    messageId: 777,
  }))
  const handle = createHandleMessage({
    now: () => now,
    classify: async () => classification,
    getTimezone: async () => 'America/Sao_Paulo',
    findExpensesByMessage: async () => existing,
    updateExpense: async () => undefined,
    sendMessage,
    setBotMessageId: async () => {},
    convert: async (amount: number) => ({ status: 'converted', baseAmount: amount, rate: 1 }),
    createPendingRequest: async (request: NewPendingRequest) => {
      created.push(request)
    },
    findPendingRequest: async () => undefined,
    findPlainAnswerTarget: async () => undefined,
    deletePendingRequest: async () => {},
    softDeleteExpenses: async (ids: number[]) => {
      softDeleted.push(ids)
    },
    findLiveExpensesByIds: async (ids: number[]) => existing.filter((r) => ids.includes(r.id)),
  } as unknown as Parameters<typeof createHandleMessage>[0])
  const post = (kind: 'edited' | 'message', text: string, extra = {}) =>
    handle({
      user: { id: 1 },
      message: { kind, messageId: 41, chatId: -1, text, sentAt, ...extra },
    } as unknown as Parameters<typeof handle>[0])
  return { post, sendMessage, created, softDeleted }
}

const chat: Classification = { intent: 'OTHER', items: [] } as unknown as Classification
const item = {
  amount: 40,
  currency: 'BRL',
  category: 'food' as const,
  description: 'mercado',
  date: null,
  usageStart: null,
  usageEnd: null,
  periodVague: false,
}

describe('editing a message into a different number of expenses', () => {
  it('asks to delete the expense when the edit reads as chat, and deletes on sim', async () => {
    const s = setup([row({})], chat)

    await s.post('edited', 'amor, que horas a gente sai?')

    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(
      'A mensagem não tem mais um gasto. Apagar café (3,50 EUR)? Responda sim ou não.',
    )
    expect(s.created).toEqual([
      expect.objectContaining({ type: 'confirm_delete', payload: { expenseIds: [7] } }),
    ])
  })

  it('offers the delete for an expense with a stated date edited into chat', async () => {
    const dated = row({ purchasedAt: new Date('2026-12-08T12:00:00Z'), usageStart: '2026-12-08' })
    const s = setup([dated], chat)

    await s.post('edited', 'amor, que horas a gente sai?')

    expect(s.created).toEqual([expect.objectContaining({ type: 'confirm_delete' })])
  })

  it.each(['20/12 a 26/12', 'euro'])(
    'does not offer a delete when an answer %s is edited',
    async (text) => {
      const s = setup([row({ purchasedAt: new Date('2026-12-08T12:00:00Z') })], chat)

      await s.post('edited', text)

      expect(s.sendMessage.mock.calls.map((call) => call[0].text)).toEqual([EDIT_NOT_APPLIED])
      expect(s.created).toEqual([])
    },
  )

  it('lists every live expense in one question', async () => {
    const s = setup([mercado, farmacia], chat)

    await s.post('edited', 'amor, que horas a gente sai?')

    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(
      'A mensagem não tem mais um gasto. Apagar mercado (R$ 40,00) e farmácia (R$ 25,00)? Responda sim ou não.',
    )
    expect(s.created[0]?.payload).toEqual({ expenseIds: [8, 9] })
  })

  it('deletes all of them when the question is answered sim', async () => {
    const s = setup([mercado, farmacia], chat)
    const handleAnswer = createHandleMessage({
      now: () => now,
      classify: async () => chat,
      getTimezone: async () => 'America/Sao_Paulo',
      findExpensesByMessage: async () => [],
      sendMessage: async () => ({ messageId: 778 }),
      createPendingRequest: async () => {},
      findPendingRequest: async (query: { type: string }) =>
        query.type !== 'confirm_delete'
          ? undefined
          : {
              id: 1,
              userId: 1,
              type: 'confirm_delete',
              originalMessage: 'x',
              originalSentAt: sentAt,
              telegramBotMessageId: 777,
              expiresAt: new Date(now.getTime() + 60_000),
              createdAt: sentAt,
              payload: { expenseIds: [8, 9] },
            },
      deletePendingRequest: async () => {},
      softDeleteExpenses: async (ids: number[]) => {
        s.softDeleted.push(ids)
      },
      findLiveExpensesByIds: async () => [mercado, farmacia],
    } as unknown as Parameters<typeof createHandleMessage>[0])

    await handleAnswer({
      user: { id: 1 },
      message: {
        kind: 'message',
        messageId: 50,
        chatId: -1,
        text: 'sim',
        sentAt,
        replyToMessageId: 777,
      },
    } as unknown as Parameters<typeof handleAnswer>[0])

    expect(s.softDeleted).toEqual([[8, 9]])
  })

  it('explains the counts when the edit has another number of expenses', async () => {
    const s = setup([mercado, farmacia], { intent: 'ADD_EXPENSE', items: [item] })

    await s.post('edited', 'mercado 40 reais')

    expect(s.sendMessage).toHaveBeenCalledWith({
      chatId: -1,
      text: 'Essa mensagem registrou 2 gastos e agora tem 1. Não sei qual mudou: para apagar um, escreva apaga o <gasto>; para corrigir, responda à confirmação dele.',
      replyToMessageId: 41,
    })
    expect(s.created).toEqual([])
  })

  it('does nothing when the classifier fails', async () => {
    const s = setup([mercado], chat)
    const failing = createHandleMessage({
      now: () => now,
      classify: async () => {
        throw new Error('boom')
      },
      getTimezone: async () => 'America/Sao_Paulo',
      findExpensesByMessage: async () => [mercado],
      updateExpense: async () => undefined,
      sendMessage: s.sendMessage,
    } as unknown as Parameters<typeof createHandleMessage>[0])
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await failing({
      user: { id: 1 },
      message: { kind: 'edited', messageId: 41, chatId: -1, text: 'amor', sentAt },
    } as unknown as Parameters<typeof failing>[0])

    expect(s.sendMessage).not.toHaveBeenCalled()
  })
})
