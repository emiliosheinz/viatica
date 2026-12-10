import { describe, expect, it, vi } from 'vitest'
import type { DailyBalance } from '../budget/daily-limit.ts'
import type { NewExpense, StoredExpense } from '../db/expenses.ts'
import type { TelegramMessage } from '../telegram/update.ts'
import { addExpenses, confirmExpenses, type ExpenseItem } from './add-expenses.ts'

const message: TelegramMessage = {
  updateId: 1,
  kind: 'message',
  messageId: 4242,
  chatId: -100123,
  telegramUserId: 555,
  text: 'x',
  sentAt: new Date('2026-12-09T01:30:00Z'),
}
const uber: ExpenseItem = {
  amount: 20,
  currency: 'BRL',
  category: 'transport',
  description: 'uber',
  date: null,
}
const balance: DailyBalance = { dailyLimit: 50_000, spentToday: 18_750, leftToday: 31_250 }

function stored(row: NewExpense, id: number, botId: number | null): StoredExpense {
  return {
    id,
    baseAmount: null,
    exchangeRate: null,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...row,
    telegramBotMessageId: botId,
  } as StoredExpense
}

function setup({ botId = null as number | null, result = balance as DailyBalance | null } = {}) {
  const inserted: NewExpense[][] = []
  const sendMessage = vi.fn(
    async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
      messageId: 777,
    }),
  )
  const getDailyBalance = vi.fn(async () => result)
  const deps = {
    convert: async (amount: number) => ({
      status: 'converted' as const,
      baseAmount: amount,
      rate: 1,
    }),
    insertExpenses: async (rows: NewExpense[]) => {
      inserted.push(rows)
    },
    findExpensesByMessage: async () =>
      (inserted[0] ?? []).map((row, i) => stored(row, i + 1, botId)),
    setBotMessageId: async () => {},
    sendMessage,
    getDailyBalance,
  }
  return { deps, sendMessage, getDailyBalance }
}

const run = (s: ReturnType<typeof setup>, items: ExpenseItem[]) =>
  addExpenses(s.deps, { userId: 7, message, items, timezone: 'America/Sao_Paulo' })
const sentText = (s: ReturnType<typeof setup>) => s.sendMessage.mock.calls[0]?.[0].text

describe('balance line in the confirmation', () => {
  it('ends a single-item confirmation with one balance line', async () => {
    const s = setup()
    await run(s, [uber])

    expect(sentText(s)).toBe('Registrado: R$ 20,00 · transporte · uber\nRestam hoje: R$ 312,50')
  })

  it('adds the balance line once after every item of a multi-item message', async () => {
    const s = setup()
    await run(s, [uber, { ...uber, description: 'metro' }])

    expect(sentText(s)).toBe(
      [
        'Registrado: R$ 20,00 · transporte · uber',
        'Registrado: R$ 20,00 · transporte · metro',
        'Restam hoje: R$ 312,50',
      ].join('\n'),
    )
  })

  it('says no budget is defined when there is none', async () => {
    const s = setup({ result: null })
    await run(s, [uber])

    expect(sentText(s)).toBe('Registrado: R$ 20,00 · transporte · uber\nNenhum orçamento definido')
  })

  it('adds the balance line when re-confirming stored rows', async () => {
    const s = setup({ result: { ...balance, leftToday: -4_000 } })
    const row = stored(
      {
        userId: 7,
        originalAmount: '20.00',
        originalCurrency: 'BRL',
        baseAmount: '20.00',
        exchangeRate: '1',
        conversionStatus: 'converted',
        category: 'transport',
        description: 'uber',
        purchasedAt: message.sentAt,
        usageStart: '2026-12-08',
        usageEnd: '2026-12-08',
        telegramUserMessageId: 4242,
        itemIndex: 0,
      },
      10,
      null,
    )
    await confirmExpenses(s.deps, message, [row])

    expect(sentText(s)).toBe(
      'Registrado: R$ 20,00 · transporte · uber\n' +
        'Limite de hoje excedido em R$ 40,00; os próximos dias foram reduzidos.',
    )
  })

  it('sends nothing and does not read the balance when every row was already answered', async () => {
    const s = setup({ botId: 500 })
    await run(s, [uber])

    expect(s.sendMessage).not.toHaveBeenCalled()
    expect(s.getDailyBalance).not.toHaveBeenCalled()
  })
})
