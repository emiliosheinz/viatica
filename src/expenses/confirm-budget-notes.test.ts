import { describe, expect, it, vi } from 'vitest'
import type { StoredExpense } from '../db/expenses.ts'
import { confirmExpenses } from './add-expenses.ts'

const row = {
  id: 1,
  userId: 1,
  originalAmount: '300.00',
  originalCurrency: 'BRL',
  baseAmount: '300.00',
  exchangeRate: '1',
  conversionStatus: 'converted',
  category: 'food',
  description: 'jantar',
  purchasedAt: new Date('2026-03-10T15:00:00Z'),
  usageStart: '2026-04-06',
  usageEnd: '2026-04-06',
  telegramUserMessageId: 4242,
  itemIndex: 0,
  telegramBotMessageId: null,
  deletedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
} as StoredExpense

function setup(withNotes: boolean) {
  const sendMessage = vi.fn(
    async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
      messageId: 777,
    }),
  )
  const budgetNotes = vi.fn(async (_rows: StoredExpense[]) => ['Nota 1', 'Nota 2'])
  const deps = {
    sendMessage,
    setBotMessageId: async () => {},
    balanceLines: async () => ['Restam hoje: R$ 500,00', 'Restam no mês: R$ 9.000,00'],
    ...(withNotes ? { budgetNotes } : {}),
  }
  return { deps, sendMessage, budgetNotes }
}

describe('confirmExpenses budget notes', () => {
  it('puts the notes after the balance line', async () => {
    const { deps, sendMessage, budgetNotes } = setup(true)
    await confirmExpenses(deps, { chatId: 1, messageId: 4242 }, [row])
    const lines = sendMessage.mock.calls[0]?.[0].text.split('\n') ?? []
    expect(lines.slice(-4)).toEqual([
      'Restam hoje: R$ 500,00',
      'Restam no mês: R$ 9.000,00',
      'Nota 1',
      'Nota 2',
    ])
    expect(budgetNotes).toHaveBeenCalledWith([row])
  })

  it('sends no extra lines without the dep', async () => {
    const { deps, sendMessage } = setup(false)
    await confirmExpenses(deps, { chatId: 1, messageId: 4242 }, [row])
    expect(sendMessage.mock.calls[0]?.[0].text.split('\n').at(-1)).toBe(
      'Restam no mês: R$ 9.000,00',
    )
  })
})
