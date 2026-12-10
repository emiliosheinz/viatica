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

function reply(text: string, replyTo = confirmationId) {
  return {
    update_id: 9,
    message: {
      message_id: 42,
      date: sentAt,
      chat: { id: -100123, type: 'supergroup' },
      from: { id: 555, is_bot: false },
      text,
      reply_to_message: { message_id: replyTo },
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
      findExpensesByMessage: async () => [],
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

describe('editing an expense by replying to its confirmation', () => {
  it('applies the new amount, confirms it with the balance and links the new confirmation', async () => {
    const { post, sendMessage, updates, relinked } = setup()

    const res = await post(reply('na verdade foi 20'))

    expect(res.status).toBe(200)
    expect(updates).toEqual([
      {
        id: 7,
        changes: expect.objectContaining({
          originalAmount: '20.00',
          originalCurrency: 'BRL',
          baseAmount: '20.00',
          conversionStatus: 'converted',
        }),
      },
    ])
    expect(sendMessage).toHaveBeenCalledWith({
      chatId: -100123,
      text: 'Atualizado: R$ 20,00 · alimentação · almoço (antes: R$ 15,00)\nRestam hoje: R$ 312,50\nRestam no mês: R$ 9.000,00',
      replyToMessageId: 42,
    })
    expect(relinked).toEqual([{ ids: [7], botMessageId: 777 }])
  })

  it('shows the previous amount when the currency changes, and none when only the text does', async () => {
    const currency = setup({ classification: edit({ currency: 'EUR' }) })
    await currency.post(reply('era em euros'))
    expect(currency.sendMessage.mock.calls[0]?.[0].text).toMatch(
      /^Atualizado: 15,00 EUR · alimentação · almoço · R\$ 90,00 \(antes: R\$ 15,00\)\n/,
    )

    const text = setup({ classification: edit({ description: 'jantar' }) })
    await text.post(reply('era jantar'))
    expect(text.sendMessage.mock.calls[0]?.[0].text).not.toContain('antes')
  })

  it('gives the classifier the replied expense so a refund becomes the net amount', async () => {
    const { post, classify, updates } = setup({
      linked: [expense({ originalAmount: '50.00', baseAmount: '50.00' })],
      classification: edit({ amount: 40 }),
    })

    await post(reply('recebi 10 de volta'))

    expect(classify).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'recebi 10 de volta',
        linkedExpense: {
          amount: '50.00',
          currency: 'BRL',
          category: 'food',
          description: 'almoço',
        },
      }),
    )
    expect(updates[0]?.changes).toMatchObject({ originalAmount: '40.00', baseAmount: '40.00' })
  })

  it('reconverts a new currency with the rate of the purchase day', async () => {
    const { post, convert, updates } = setup({
      classification: edit({ amount: 20, currency: 'EUR' }),
    })

    await post(reply('foi 20 euros'))

    expect(convert).toHaveBeenCalledWith(20, 'EUR', '2026-12-09')
    expect(updates[0]?.changes).toMatchObject({
      originalAmount: '20.00',
      originalCurrency: 'EUR',
      baseAmount: '120.00',
      exchangeRate: '6',
    })
  })

  it('keeps the conversion when only the description changes', async () => {
    const { post, convert, updates } = setup({ classification: edit({ description: 'jantar' }) })

    await post(reply('era jantar'))

    expect(convert).not.toHaveBeenCalled()
    expect(updates[0]?.changes).not.toHaveProperty('baseAmount')
    expect(updates[0]?.changes).toMatchObject({ description: 'jantar' })
  })

  it('adds the 80% alert of the edited expense to the confirmation', async () => {
    const alert =
      'Os gastos de dezembro de 2026 chegaram a 80% do orçamento (R$ 12.100,00 de R$ 15.000,00).'
    const budgetNotes = vi.fn(async () => [alert])
    const { post, sendMessage } = setup({ budgetNotes })

    await post(reply('na verdade foi 20'))

    expect(budgetNotes).toHaveBeenCalledWith([expect.objectContaining({ originalAmount: '20.00' })])
    expect(sendMessage.mock.calls[0]?.[0].text.endsWith(`\n${alert}`)).toBe(true)
  })

  it('refuses an expense of a closed month and leaves it unchanged', async () => {
    const { post, sendMessage, updates, relinked } = setup({
      linked: [expense({ usageStart: '2026-11-30', usageEnd: '2026-11-30' })],
    })

    await post(reply('na verdade foi 20'))

    expect(updates).toEqual([])
    expect(relinked).toEqual([])
    expect(sendMessage).toHaveBeenCalledWith({
      chatId: -100123,
      text: 'Esse gasto é de um mês já fechado e não pode ser alterado.',
      replyToMessageId: 42,
    })
  })

  it('refuses an edit that would move the expense into a closed month', async () => {
    const { post, sendMessage, updates } = setup({ classification: edit({ date: '2026-11-28' }) })

    await post(reply('foi em 28/11'))

    expect(updates).toEqual([])
    expect(sendMessage.mock.calls[0]?.[0].text).toBe(
      'Esse gasto é de um mês já fechado e não pode ser alterado.',
    )
  })

  it('edits an advance purchase for a future month', async () => {
    const { post, updates } = setup({
      linked: [expense({ usageStart: '2027-02-10', usageEnd: '2027-02-14' })],
    })

    await post(reply('na verdade foi 20'))

    expect(updates).toHaveLength(1)
  })

  it('only confirms again when the expense was already edited after the reply was sent', async () => {
    const { post, sendMessage, updates, relinked } = setup({
      linked: [expense({ originalAmount: '20.00', baseAmount: '20.00', updatedAt: now })],
    })

    await post(reply('na verdade foi 20'))

    expect(updates).toEqual([])
    expect(sendMessage.mock.calls[0]?.[0].text).toMatch(/^Atualizado: R\$ 20,00/)
    expect(relinked).toEqual([{ ids: [7], botMessageId: 777 }])
  })

  it('asks which one when the confirmation lists several expenses', async () => {
    const { post, sendMessage, classify, updates } = setup({
      linked: [expense(), expense({ id: 8, itemIndex: 1, description: 'uber' })],
    })

    await post(reply('na verdade foi 20'))

    expect(classify).toHaveBeenCalledWith(expect.objectContaining({ linkedExpense: undefined }))
    expect(updates).toEqual([])
    expect(sendMessage.mock.calls[0]?.[0].text).toBe(
      'Qual gasto?\n1. almoço (R$ 15,00) em 09/12\n2. uber (R$ 15,00) em 09/12\nResponda com o número.',
    )
  })

  it('handles a reply with another intent as a new message', async () => {
    const { post, inserted, updates } = setup({
      classification: {
        intent: 'ADD_EXPENSE',
        items: [
          { amount: 30, currency: 'BRL', category: 'transport', description: 'uber', date: null },
        ],
      },
    })

    await post(reply('uber 30 reais'))

    expect(updates).toEqual([])
    expect(inserted[0]).toMatchObject([{ originalAmount: '30.00', description: 'uber' }])
  })

  it('handles a reply to a bot message with no live expense as before', async () => {
    const { post, classify, inserted } = setup()

    await post(reply('uber 30 reais', 999))

    expect(classify).not.toHaveBeenCalled()
    expect(inserted[0]).toMatchObject([{ originalAmount: '30.00' }])
  })

  it('changes nothing when the edit names no field', async () => {
    const { post, sendMessage, updates } = setup({ classification: edit({ amount: null }) })

    await post(reply('na verdade foi'))

    expect(updates).toEqual([])
    expect(sendMessage).not.toHaveBeenCalled()
  })
})
