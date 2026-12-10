import { describe, expect, it } from 'vitest'
import type { StoredExpense } from '../db/expenses.ts'
import { editedFields } from './edit.ts'

const expense = {
  originalAmount: '50.00',
  originalCurrency: 'BRL',
  category: 'food',
  description: 'jantar',
  purchasedAt: new Date('2026-12-09T15:00:00Z'),
  usageStart: '2026-12-09',
  usageEnd: '2026-12-09',
} as StoredExpense

describe('a partial refund', () => {
  it('leaves the expense at its amount minus the refund', () => {
    expect(editedFields(expense, { refundAmount: 10.1 }, 'UTC').originalAmount).toBe('39.90')
  })

  it('changes no amount when it would leave nothing', () => {
    expect(editedFields(expense, { refundAmount: 50 }, 'UTC').originalAmount).toBe('50.00')
  })

  it('gives way to a stated new total', () => {
    expect(editedFields(expense, { amount: 45, refundAmount: 10 }, 'UTC').originalAmount).toBe(
      '45.00',
    )
  })
})
