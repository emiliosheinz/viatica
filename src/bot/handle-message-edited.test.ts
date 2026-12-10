import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import type { ExpenseChanges, NewExpense, StoredExpense } from '../db/expenses.ts'
import type { Classification } from '../llm/classify.ts'
import { createHandleMessage } from './handle-message.ts'

const ana = { id: 1, name: 'Ana' }
const confirmationId = 500
// 2026-12-09T12:00:00Z, a Wednesday afternoon in São Paulo.
const sentAt = 1_796_817_600
const now = new Date(sentAt * 1000 + 2000)

function editedMessage(text: string, messageId = 41) {
  return {
    update_id: 9,
    edited_message: {
      message_id: messageId,
      date: sentAt,
      chat: { id: -100123, type: 'supergroup' },
      from: { id: 555, is_bot: false },
      text,
    },
  }
}

function expense(overrides: Partial<StoredExpense> = {}): StoredExpense {
  return {
    id: 7,
    userId: 1,
    originalAmount: '15.00',
    originalCurrency: 'BRL',
    baseAmount: '15.00',
    exchangeRate: '1',
    conversionStatus: 'converted',
    category: 'food',
    description: 'almoço',
    purchasedAt: new Date('2026-12-09T11:00:00Z'),
    usageStart: '2026-12-09',
    usageEnd: '2026-12-09',
    telegramUserMessageId: 41,
    telegramBotMessageId: confirmationId,
    itemIndex: 0,
    deletedAt: null,
    createdAt: new Date('2026-12-09T11:00:00Z'),
    updatedAt: new Date('2026-12-09T11:00:00Z'),
    ...overrides,
  }
}

const edit = (changes: NonNullable<Classification['changes']>): Classification => ({
  intent: 'EDIT_EXPENSE',
  items: [],
  changes,
})

function setup({
  linked = [expense()],
  classification = edit({ amount: 20 }),
  budgetNotes = async () => [] as string[],
}: {
  linked?: StoredExpense[]
  classification?: Classification
  budgetNotes?: (rows: StoredExpense[]) => Promise<string[]>
} = {}) {
  const updates: { id: number; changes: ExpenseChanges }[] = []
  const inserted: NewExpense[][] = []
  const relinked: { ids: number[]; botMessageId: number }[] = []
  const classify = vi.fn(async (_input: unknown) => classification)
  const convert = vi.fn(async (amount: number, currency: string) =>
    currency === 'BRL'
      ? { status: 'converted' as const, baseAmount: amount, rate: 1 }
      : { status: 'converted' as const, baseAmount: amount * 6, rate: 6 },
  )
  const sendMessage = vi.fn(
    async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
      messageId: 777,
    }),
  )
  const app = createApp({
    pingDb: async () => {},
    webhookSecret: 's',
    findUser: async () => ana,
    claimUpdate: async () => true,
    releaseUpdate: async () => {},
    handleMessage: createHandleMessage({
      now: () => now,
      classify,
      getTimezone: async () => 'America/Sao_Paulo',
      setTimezone: async (name) => name,
      setBudget: async (input) => ({
        monthlyAmount: input.amount,
        effectiveFrom: input.effectiveFrom,
      }),
      convert,
      insertExpenses: async (rows) => {
        inserted.push(rows)
      },
      findExpensesByMessage: async (messageId) => (messageId === 41 ? linked : []),
      setBotMessageId: async (ids, botMessageId) => {
        relinked.push({ ids, botMessageId })
      },
      sendMessage,
      createPendingRequest: async () => {},
      findPendingRequest: async () => undefined,
      deletePendingRequest: async () => {},
      balanceLines: async () => ['Restam hoje: R$ 312,50', 'Restam no mês: R$ 9.000,00'],
      budgetNotes,
      findExpensesByBotMessage: async (botMessageId) =>
        botMessageId === confirmationId ? linked : [],
      updateExpense: async (id, changes) => {
        updates.push({ id, changes })
        const row = linked.find((e) => e.id === id)
        return row && { ...row, ...changes, updatedAt: now }
      },
    }),
  })
  const post = (body: unknown) =>
    app.request('/telegram/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 's' },
      body: JSON.stringify(body),
    })
  return { post, sendMessage, classify, convert, updates, inserted, relinked }
}

describe('editing the original message', () => {
  it('updates the expense to the edited text and confirms it', async () => {
    const { post, sendMessage, updates, relinked, classify } = setup()

    await post(editedMessage('almoço 25 reais'))

    expect(classify).not.toHaveBeenCalled()
    expect(updates).toEqual([
      {
        id: 7,
        changes: expect.objectContaining({ originalAmount: '25.00', baseAmount: '25.00' }),
      },
    ])
    expect(sendMessage).toHaveBeenCalledWith({
      chatId: -100123,
      text: 'Atualizado: R$ 25,00 · alimentação · almoço (antes: R$ 15,00)\nRestam hoje: R$ 312,50\nRestam no mês: R$ 9.000,00',
      replyToMessageId: 41,
    })
    expect(relinked).toEqual([{ ids: [7], botMessageId: 777 }])
  })

  it('re-extracts with the classifier dated by the original send time', async () => {
    const { post, classify, updates } = setup({
      classification: {
        intent: 'ADD_EXPENSE',
        items: [
          {
            amount: 30,
            currency: null,
            category: 'other',
            description: 'almoço de ontem',
            date: '2026-12-08',
          },
        ],
      },
    })

    await post(editedMessage('almoço de ontem foi 30'))

    expect(classify).toHaveBeenCalledWith(
      expect.objectContaining({ now: new Date(sentAt * 1000), timezone: 'America/Sao_Paulo' }),
    )
    // No currency keeps the stored one; the classifier's wording keeps the stored category and description.
    expect(updates[0]?.changes).toMatchObject({
      originalAmount: '30.00',
      originalCurrency: 'BRL',
      category: 'food',
      description: 'almoço',
      purchasedAt: new Date('2026-12-08T12:00:00Z'),
      usageStart: '2026-12-08',
      usageEnd: '2026-12-08',
    })
  })

  it('does nothing for an edited message that created no expense', async () => {
    const { post, sendMessage, updates } = setup()

    await post(editedMessage('almoço 25 reais', 99))

    expect(updates).toEqual([])
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('does nothing when the edit leaves the expense unchanged', async () => {
    const { post, sendMessage, updates } = setup()

    await post(editedMessage('15 reais almoço'))

    expect(updates).toEqual([])
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('refuses an expense of a closed month and leaves it unchanged', async () => {
    const { post, sendMessage, updates } = setup({
      linked: [expense({ usageStart: '2026-11-30', usageEnd: '2026-11-30' })],
    })

    await post(editedMessage('almoço 25 reais'))

    expect(updates).toEqual([])
    expect(sendMessage.mock.calls[0]?.[0].text).toBe(
      'Esse gasto é de um mês já fechado e não pode ser alterado.',
    )
  })

  it('suggests a reply-edit when the item count changes', async () => {
    const { post, sendMessage, updates } = setup({
      classification: {
        intent: 'ADD_EXPENSE',
        items: [
          { amount: 15, currency: 'BRL', category: 'food', description: 'almoço', date: null },
          { amount: 10, currency: 'BRL', category: 'transport', description: 'uber', date: null },
        ],
      },
    })

    await post(editedMessage('almoço 15 e uber 10 reais'))

    expect(updates).toEqual([])
    expect(sendMessage.mock.calls[0]?.[0].text).toBe(
      'Essa mensagem registrou 1 gasto e agora tem 2. Não sei qual mudou: para apagar um, escreva apaga o <gasto>; para corrigir, responda à confirmação dele.',
    )
  })

  it('applies a redelivered edit once', async () => {
    const row = expense()
    const { post, updates } = setup({ linked: [row] })

    await post(editedMessage('almoço 25 reais'))
    Object.assign(row, updates[0]?.changes)
    await post(editedMessage('almoço 25 reais'))

    expect(updates).toHaveLength(1)
  })

  it('matches items by their position in the message when a sibling was deleted', async () => {
    const deleted = expense({ id: 6, itemIndex: 0, deletedAt: new Date() })
    const live = expense({ id: 7, itemIndex: 1, description: 'uber', category: 'transport' })
    const { post, updates } = setup({
      linked: [deleted, live],
      classification: {
        intent: 'ADD_EXPENSE',
        items: [
          { amount: 15, currency: 'BRL', category: 'food', description: 'almoço', date: null },
          { amount: 12, currency: 'BRL', category: 'transport', description: 'uber', date: null },
        ],
      },
    })

    await post(editedMessage('almoço 15 e uber 12 reais'))

    expect(updates).toEqual([
      { id: 7, changes: expect.objectContaining({ originalAmount: '12.00' }) },
    ])
  })

  it('asks to delete the expense when the text is no longer an expense', async () => {
    const { post, sendMessage, updates } = setup({
      linked: [expense({ purchasedAt: new Date(sentAt * 1000) })],
      classification: { intent: 'NONE', items: [] },
    })

    await post(editedMessage('deixa pra lá'))

    expect(updates).toEqual([])
    expect(sendMessage.mock.calls[0]?.[0].text).toBe(
      'A mensagem não tem mais um gasto. Apagar almoço (R$ 15,00)? Responda sim ou não.',
    )
  })

  it('does not offer a delete when the edited reply answered a question about an earlier message', async () => {
    // The row is dated by the original message, which came before this reply.
    const { post, sendMessage } = setup({ classification: { intent: 'NONE', items: [] } })

    await post(editedMessage('euros'))

    expect(sendMessage.mock.calls[0]?.[0].text).toMatch(/^Não consegui aplicar essa edição/)
  })

  it('does nothing when the classifier fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { post, sendMessage, updates, classify } = setup()
    classify.mockRejectedValueOnce(new Error('overloaded'))

    await post(editedMessage('almoço de ontem foi 30'))

    expect(updates).toEqual([])
    expect(sendMessage).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })
})
