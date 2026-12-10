import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import type { DailyBalance } from '../budget/daily-limit.ts'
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
      getDailyBalance: async (): Promise<DailyBalance | null> => ({
        dailyLimit: 50_000,
        spentToday: 18_750,
        leftToday: 31_250,
      }),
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

describe('correcting an expense in reais', () => {
  const eur = expense({
    originalAmount: '25.00',
    originalCurrency: 'EUR',
    baseAmount: '150.00',
    exchangeRate: '6',
  })

  it('keeps the original amount and stores the reais charged with their effective rate', async () => {
    const { post, convert, updates, sendMessage } = setup({
      linked: [eur],
      classification: edit({ correctedBrlAmount: 132 }),
    })

    await post(reply('na verdade foi 132 reais'))

    expect(convert).not.toHaveBeenCalled()
    expect(updates[0]?.changes).toMatchObject({
      originalAmount: '25.00',
      originalCurrency: 'EUR',
      baseAmount: '132.00',
      exchangeRate: '5.28000000',
      conversionStatus: 'converted',
    })
    expect(sendMessage.mock.calls[0]?.[0].text).toBe(
      'Atualizado: 25,00 EUR · alimentação · almoço · R$ 132,00\nRestam hoje: R$ 312,50',
    )
  })

  it('converts a pending expense', async () => {
    const pending = expense({
      originalAmount: '25.00',
      originalCurrency: 'EUR',
      baseAmount: null,
      exchangeRate: null,
      conversionStatus: 'pending',
    })
    const { post, updates } = setup({
      linked: [pending],
      classification: edit({ correctedBrlAmount: 132 }),
    })

    await post(reply('foram 132 reais'))

    expect(updates[0]?.changes).toMatchObject({
      baseAmount: '132.00',
      conversionStatus: 'converted',
    })
  })

  it('still reconverts a new amount in the original currency', async () => {
    const { post, convert, updates } = setup({
      linked: [eur],
      classification: edit({ amount: 20 }),
    })

    await post(reply('na verdade foi 20'))

    expect(convert).toHaveBeenCalledWith(20, 'EUR', '2026-12-09')
    expect(updates[0]?.changes).toMatchObject({ originalAmount: '20.00', baseAmount: '120.00' })
  })

  it('reads reais charged for a BRL expense as its new amount', async () => {
    const { post, updates } = setup({ classification: edit({ correctedBrlAmount: 18 }) })

    await post(reply('foram 18 reais'))

    expect(updates[0]?.changes).toMatchObject({ originalAmount: '18.00', baseAmount: '18.00' })
  })

  it('keeps the original currency when the model also reports BRL', async () => {
    const { post, updates } = setup({
      linked: [eur],
      classification: edit({ correctedBrlAmount: 132, currency: 'BRL' }),
    })

    await post(reply('na verdade foi 132 reais'))

    expect(updates[0]?.changes).toMatchObject({
      originalAmount: '25.00',
      originalCurrency: 'EUR',
      baseAmount: '132.00',
      exchangeRate: '5.28000000',
    })
  })

  it('takes the rate from the reais charged for a new amount', async () => {
    const { post, updates } = setup({
      linked: [eur],
      classification: edit({ amount: 20, correctedBrlAmount: 110 }),
    })

    await post(reply('foram 20 euros, 110 reais no cartão'))

    expect(updates[0]?.changes).toMatchObject({
      originalAmount: '20.00',
      baseAmount: '110.00',
      exchangeRate: '5.50000000',
    })
  })

  it('keeps the foreign total when the model also sends the reais as the amount', async () => {
    for (const changes of [
      { correctedBrlAmount: 132, amount: 132 },
      { correctedBrlAmount: 132, amount: 132, currency: 'BRL' },
    ]) {
      const { post, updates } = setup({ linked: [eur], classification: edit(changes) })

      await post(reply('na verdade foi 132 reais'))

      expect(updates[0]?.changes).toMatchObject({
        originalAmount: '25.00',
        originalCurrency: 'EUR',
        baseAmount: '132.00',
        exchangeRate: '5.28000000',
      })
    }
  })
})
