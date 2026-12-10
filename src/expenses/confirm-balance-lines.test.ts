import { describe, expect, it, vi } from 'vitest'
import type { StoredExpense } from '../db/expenses.ts'
import { confirmationText } from './add-expenses.ts'

const row = {
  id: 10,
  userId: 7,
  originalAmount: '20.00',
  originalCurrency: 'BRL',
  baseAmount: '20.00',
  exchangeRate: '1',
  conversionStatus: 'converted',
  category: 'transport',
  description: 'uber',
  purchasedAt: new Date('2026-12-09T01:30:00Z'),
  usageStart: '2026-12-08',
  usageEnd: '2026-12-08',
  telegramUserMessageId: 4242,
  telegramBotMessageId: null,
  itemIndex: 0,
  deletedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
} as StoredExpense

describe('balance lines in the confirmation', () => {
  it('asks for the lines of the confirmed rows and puts them after the confirmation', async () => {
    const balanceLines = vi.fn(async () => ['Restam hoje: R$ 312,50', 'Restam no mês: R$ 900,00'])

    expect(await confirmationText({ balanceLines }, [row])).toBe(
      'Registrado: R$ 20,00 · transporte · uber\nRestam hoje: R$ 312,50\nRestam no mês: R$ 900,00',
    )
    expect(balanceLines).toHaveBeenCalledWith([row])
  })
})
