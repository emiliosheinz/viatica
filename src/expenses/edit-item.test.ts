import { describe, expect, it } from 'vitest'
import type { StoredExpense } from '../db/expenses.ts'
import { changesFromItem, editedFields, isUnchanged } from './edit.ts'

const tz = 'America/Sao_Paulo'

const expense = {
  id: 7,
  originalAmount: '15.00',
  originalCurrency: 'BRL',
  category: 'food',
  description: 'almoço',
  purchasedAt: new Date('2026-12-09T15:00:00Z'),
  usageStart: '2026-12-09',
  usageEnd: '2026-12-09',
} as StoredExpense

const item = {
  amount: 15,
  currency: 'BRL',
  category: 'food',
  description: 'almoço',
  date: null,
} as const

describe('changesFromItem', () => {
  it('leaves an expense that matches the item unchanged', () => {
    const fields = editedFields(expense, changesFromItem(expense, item, tz), tz)

    expect(isUnchanged(expense, fields)).toBe(true)
  })

  it('keeps the stored purchase moment when the item names the same day', () => {
    const fields = editedFields(
      expense,
      changesFromItem(expense, { ...item, date: '2026-12-09' }, tz),
      tz,
    )

    expect(isUnchanged(expense, fields)).toBe(true)
  })

  it('keeps the stored currency when the item has none', () => {
    const fields = editedFields(
      expense,
      changesFromItem(expense, { ...item, amount: 25, currency: null }, tz),
      tz,
    )

    expect(fields).toMatchObject({ originalAmount: '25.00', originalCurrency: 'BRL' })
    expect(isUnchanged(expense, fields)).toBe(false)
  })

  it('takes a stated usage period', () => {
    const stay = { ...item, usageStart: '2026-12-20', usageEnd: '2026-12-23' }
    const fields = editedFields(expense, changesFromItem(expense, stay, tz), tz)

    expect(fields).toMatchObject({ usageStart: '2026-12-20', usageEnd: '2026-12-23' })
  })
})
