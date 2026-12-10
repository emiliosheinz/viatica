import { describe, expect, it, vi } from 'vitest'
import type { ExpenseChanges, NewExpense, StoredExpense } from '../db/expenses.ts'
import type { NewPendingRequest, PendingRequest } from '../db/pending-requests.ts'
import { CURRENCY_QUESTION } from '../expenses/replies.ts'
import { type Classification, SENDER_PAID } from '../llm/classify.ts'
import type { TelegramMessage } from '../telegram/update.ts'
import { createHandleMessage } from './handle-message.ts'

const emilio = { id: 1, name: 'Emilio' }
const eduarda = { id: 2, name: 'Eduarda Souza' }
const sentAt = new Date('2026-12-09T22:00:00Z')

const dinner = {
  amount: 60,
  currency: 'BRL',
  category: 'food',
  description: 'jantar',
  date: null,
} as const

function message(text: string, messageId: number, replyToMessageId?: number): TelegramMessage {
  return {
    updateId: messageId,
    kind: 'message',
    messageId,
    chatId: -100123,
    telegramUserId: 555,
    text,
    sentAt,
    ...(replyToMessageId !== undefined && { replyToMessageId }),
  }
}

function setup(classification: Classification, pending?: PendingRequest) {
  const inserted: NewExpense[][] = []
  const classify = vi.fn(async (_input: { users?: string[] }) => classification)
  const sendMessage = vi.fn(
    async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
      messageId: 777,
    }),
  )
  const createPendingRequest = vi.fn(async (_row: NewPendingRequest) => {})
  const handle = createHandleMessage({
    classify,
    listUsers: async () => [emilio, eduarda],
    getTimezone: async () => 'America/Sao_Paulo',
    setTimezone: vi.fn(),
    setBudget: vi.fn(),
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
    createPendingRequest,
    findPendingRequest: async (query) =>
      pending?.telegramBotMessageId === query.telegramBotMessageId &&
      pending.userId === query.userId &&
      pending.type === query.type
        ? pending
        : undefined,
    deletePendingRequest: async () => {},
    now: () => sentAt,
  })
  return { handle, inserted, classify, sendMessage, createPendingRequest }
}

describe('expense paid by the other user', () => {
  it('records the item under the named user and says so in the confirmation', async () => {
    const s = setup({ intent: 'ADD_EXPENSE', items: [{ ...dinner, paidBy: 'Eduarda Souza' }] })

    await s.handle({ user: emilio, message: message('a Duda pagou o jantar, 60 reais', 42) })

    expect(s.classify.mock.calls[0]?.[0].users).toEqual(['Emilio', 'Eduarda Souza'])
    expect(s.inserted[0]?.[0]?.userId).toBe(eduarda.id)
    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(
      'Registrado: R$ 60,00 · alimentação · jantar · pago por Eduarda Souza',
    )
  })

  it('keeps the sender when the name matches no user', async () => {
    const s = setup({ intent: 'ADD_EXPENSE', items: [{ ...dinner, paidBy: 'Carla' }] })

    await s.handle({ user: emilio, message: message('a Carla pagou o jantar, 60 reais', 42) })

    expect(s.inserted[0]?.[0]?.userId).toBe(emilio.id)
    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(
      'Registrado: R$ 60,00 · alimentação · jantar',
    )
  })

  it('asks the sender for the currency, then records under the payer once answered', async () => {
    const asked = setup({
      intent: 'ADD_EXPENSE',
      items: [{ ...dinner, currency: null, paidBy: 'Eduarda Souza' }],
    })
    await asked.handle({ user: emilio, message: message('a Duda pagou o jantar, 60', 42) })
    expect(asked.sendMessage.mock.calls[0]?.[0].text).toBe(CURRENCY_QUESTION)
    expect(asked.createPendingRequest.mock.calls[0]?.[0].userId).toBe(emilio.id)

    const pending = {
      id: 1,
      userId: emilio.id,
      type: 'currency',
      originalMessage: 'a Duda pagou o jantar, 60',
      telegramBotMessageId: 777,
      originalSentAt: sentAt,
      payload: null,
      expiresAt: new Date(sentAt.getTime() + 600_000),
      createdAt: sentAt,
    } as PendingRequest
    const answered = setup(
      { intent: 'ADD_EXPENSE', items: [{ ...dinner, currency: null, paidBy: 'Eduarda Souza' }] },
      pending,
    )
    await answered.handle({ user: emilio, message: message('reais', 43, 777) })

    expect(answered.inserted[0]?.[0]?.userId).toBe(eduarda.id)
  })
})

describe('editing an expense paid by the other user', () => {
  const stored = {
    id: 7,
    userId: eduarda.id,
    originalAmount: '60.00',
    originalCurrency: 'BRL',
    baseAmount: '60.00',
    exchangeRate: '1',
    conversionStatus: 'converted',
    category: 'food',
    description: 'jantar',
    purchasedAt: new Date('2026-12-09T21:00:00Z'),
    usageStart: '2026-12-09',
    usageEnd: '2026-12-09',
    telegramUserMessageId: 41,
    telegramBotMessageId: 500,
    itemIndex: 0,
    deletedAt: null,
    createdAt: new Date('2026-12-09T21:00:00Z'),
    updatedAt: new Date('2026-12-09T21:00:00Z'),
  } satisfies StoredExpense

  function setupEdit(classification: Classification) {
    const sendMessage = vi.fn(
      async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
        messageId: 777,
      }),
    )
    const handle = createHandleMessage({
      classify: async () => classification,
      listUsers: async () => [emilio, eduarda],
      getTimezone: async () => 'America/Sao_Paulo',
      setTimezone: vi.fn(),
      setBudget: vi.fn(),
      convert: async (amount) => ({ status: 'converted', baseAmount: amount, rate: 1 }),
      insertExpenses: async () => {},
      findExpensesByMessage: async (id) => (id === stored.telegramUserMessageId ? [stored] : []),
      findExpensesByBotMessage: async () => [stored],
      updateExpense: async (_id, changes) => ({ ...stored, ...changes }),
      setBotMessageId: async () => {},
      sendMessage,
      createPendingRequest: vi.fn(),
      findPendingRequest: async () => undefined,
      deletePendingRequest: async () => {},
      now: () => sentAt,
    })
    return { handle, sendMessage }
  }

  it('names the payer when the sender corrects it by reply', async () => {
    const s = setupEdit({ intent: 'EDIT_EXPENSE', items: [], changes: { amount: 70 } })

    await s.handle({ user: emilio, message: message('foi 70', 43, 500) })

    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(
      'Atualizado: R$ 70,00 · alimentação · jantar · pago por Eduarda Souza (antes: R$ 60,00)',
    )
  })

  it('names the payer when the sender edits the original message', async () => {
    const s = setupEdit({
      intent: 'ADD_EXPENSE',
      items: [{ ...dinner, amount: 70, paidBy: 'Eduarda Souza' }],
    })

    await s.handle({
      user: emilio,
      message: { ...message('a Duda pagou o jantar, 70 reais', 41), kind: 'edited' },
    })

    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(
      'Atualizado: R$ 70,00 · alimentação · jantar · pago por Eduarda Souza (antes: R$ 60,00)',
    )
  })
})

describe('correcting who paid', () => {
  function setupPayerEdit(classification: Classification, userId: number) {
    const updates: { id: number; changes: ExpenseChanges }[] = []
    const stored = {
      id: 7,
      userId,
      originalAmount: '60.00',
      originalCurrency: 'BRL',
      baseAmount: '60.00',
      exchangeRate: '1',
      conversionStatus: 'converted',
      category: 'food',
      description: 'jantar',
      purchasedAt: new Date('2026-12-09T21:00:00Z'),
      usageStart: '2026-12-09',
      usageEnd: '2026-12-09',
      telegramUserMessageId: 41,
      telegramBotMessageId: 500,
      itemIndex: 0,
      deletedAt: null,
      createdAt: new Date('2026-12-09T21:00:00Z'),
      updatedAt: new Date('2026-12-09T21:00:00Z'),
    } satisfies StoredExpense
    const sendMessage = vi.fn(
      async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
        messageId: 777,
      }),
    )
    const handle = createHandleMessage({
      classify: async () => classification,
      listUsers: async () => [emilio, eduarda],
      getTimezone: async () => 'America/Sao_Paulo',
      setTimezone: vi.fn(),
      setBudget: vi.fn(),
      convert: async (amount) => ({ status: 'converted', baseAmount: amount, rate: 1 }),
      insertExpenses: async () => {},
      findExpensesByMessage: async (id) => (id === stored.telegramUserMessageId ? [stored] : []),
      findExpensesByBotMessage: async () => [stored],
      updateExpense: async (id, changes) => {
        updates.push({ id, changes })
        return { ...stored, ...changes }
      },
      setBotMessageId: async () => {},
      sendMessage,
      createPendingRequest: vi.fn(),
      findPendingRequest: async () => undefined,
      deletePendingRequest: async () => {},
      now: () => sentAt,
    })
    return { handle, updates, sendMessage }
  }

  it('moves the expense to the user a reply names', async () => {
    const s = setupPayerEdit(
      { intent: 'EDIT_EXPENSE', items: [], changes: { paidBy: 'Eduarda Souza' } },
      emilio.id,
    )

    await s.handle({ user: emilio, message: message('foi a Duda que pagou', 43, 500) })

    expect(s.updates[0]?.changes.userId).toBe(eduarda.id)
    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(
      'Atualizado: R$ 60,00 · alimentação · jantar · pago por Eduarda Souza',
    )
  })

  it('moves the expense to the sender who says they paid', async () => {
    const s = setupPayerEdit(
      { intent: 'EDIT_EXPENSE', items: [], changes: { paidBy: SENDER_PAID } },
      eduarda.id,
    )

    await s.handle({ user: emilio, message: message('eu que paguei', 43, 500) })

    expect(s.updates[0]?.changes.userId).toBe(emilio.id)
    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(
      'Atualizado: R$ 60,00 · alimentação · jantar',
    )
  })

  it('moves the expense when the original message is edited to name another payer', async () => {
    const s = setupPayerEdit(
      { intent: 'ADD_EXPENSE', items: [{ ...dinner, paidBy: 'Eduarda Souza' }] },
      emilio.id,
    )

    await s.handle({
      user: emilio,
      message: { ...message('a Duda pagou o jantar, 60 reais', 41), kind: 'edited' },
    })

    expect(s.updates[0]?.changes.userId).toBe(eduarda.id)
  })

  it('moves the expense back to the sender when the edit drops the payer', async () => {
    const s = setupPayerEdit({ intent: 'ADD_EXPENSE', items: [dinner] }, eduarda.id)

    await s.handle({
      user: emilio,
      message: { ...message('jantar, 60 reais', 41), kind: 'edited' },
    })

    expect(s.updates[0]?.changes.userId).toBe(emilio.id)
  })
})
