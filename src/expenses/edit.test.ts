import { describe, expect, it, vi } from 'vitest'
import type { StoredExpense } from '../db/expenses.ts'
import { applyExpenseEdit, editedFields, isClosedMonth } from './edit.ts'

const tz = 'America/Sao_Paulo'

function expense(overrides: Partial<StoredExpense> = {}): StoredExpense {
  return {
    id: 7,
    userId: 1,
    originalAmount: '25.00',
    originalCurrency: 'EUR',
    baseAmount: '150.00',
    exchangeRate: '6',
    conversionStatus: 'converted',
    category: 'food',
    description: 'almoço',
    purchasedAt: new Date('2026-12-09T15:00:00Z'),
    usageStart: '2026-12-09',
    usageEnd: '2026-12-09',
    telegramUserMessageId: 41,
    telegramBotMessageId: 500,
    itemIndex: 0,
    deletedAt: null,
    createdAt: new Date('2026-12-09T15:00:00Z'),
    updatedAt: new Date('2026-12-09T15:00:00Z'),
    ...overrides,
  }
}

describe('isClosedMonth', () => {
  const now = new Date('2026-12-09T15:00:00Z')

  it('locks a past month and leaves the current and future months open', () => {
    expect(isClosedMonth({ usageStart: '2026-11-30' }, now, tz)).toBe(true)
    expect(isClosedMonth({ usageStart: '2026-12-01' }, now, tz)).toBe(false)
    expect(isClosedMonth({ usageStart: '2027-01-15' }, now, tz)).toBe(false)
  })

  it('reads the current month in the group timezone', () => {
    // 23:30 on Nov 30 in São Paulo is already December in UTC.
    const lateNovember = new Date('2026-12-01T02:30:00Z')

    expect(isClosedMonth({ usageStart: '2026-11-15' }, lateNovember, tz)).toBe(false)
    expect(isClosedMonth({ usageStart: '2026-11-15' }, lateNovember, 'UTC')).toBe(true)
  })

  it('locks a stay that started in a closed month', () => {
    expect(isClosedMonth({ usageStart: '2026-11-28' }, now, tz)).toBe(true)
  })
})

describe('editedFields', () => {
  it('changes only the fields given', () => {
    expect(editedFields(expense(), { amount: 20 }, tz)).toEqual({
      originalAmount: '20.00',
      originalCurrency: 'EUR',
      category: 'food',
      description: 'almoço',
      purchasedAt: new Date('2026-12-09T15:00:00Z'),
      usageStart: '2026-12-09',
      usageEnd: '2026-12-09',
      userId: 1,
    })
  })

  it('records the expense under the payer the edit names', () => {
    expect(editedFields(expense(), {}, tz, 2).userId).toBe(2)
  })

  it('moves a usage day that was the purchase day along with a new date', () => {
    const fields = editedFields(expense(), { date: '2026-12-07' }, tz)

    expect(fields).toMatchObject({
      purchasedAt: new Date('2026-12-07T12:00:00Z'),
      usageStart: '2026-12-07',
      usageEnd: '2026-12-07',
    })
  })

  it('keeps a stay when only the purchase date changes', () => {
    const stay = expense({ usageStart: '2027-01-10', usageEnd: '2027-01-14' })

    expect(editedFields(stay, { date: '2026-12-07' }, tz)).toMatchObject({
      usageStart: '2027-01-10',
      usageEnd: '2027-01-14',
    })
  })

  it('completes a stated end day from the new date', () => {
    expect(
      editedFields(expense(), { date: '2026-12-11', usageEnd: '2026-12-13' }, tz),
    ).toMatchObject({
      purchasedAt: new Date('2026-12-11T12:00:00Z'),
      usageStart: '2026-12-11',
      usageEnd: '2026-12-13',
    })
  })

  it('takes stated usage days and ignores an invalid period', () => {
    const stay = expense({ usageStart: '2027-01-10', usageEnd: '2027-01-14' })

    expect(editedFields(stay, { usageEnd: '2027-01-16' }, tz)).toMatchObject({
      usageStart: '2027-01-10',
      usageEnd: '2027-01-16',
    })
    expect(
      editedFields(stay, { usageStart: '2027-01-20', usageEnd: '2026-01-01' }, tz),
    ).toMatchObject({ usageStart: '2027-01-10', usageEnd: '2027-01-14' })
  })
})

describe('applyExpenseEdit', () => {
  const setup = () => {
    const convert = vi.fn(async (amount: number) => ({
      status: 'converted' as const,
      baseAmount: amount * 6,
      rate: 6,
    }))
    const updateExpense = vi.fn(async (_id: number, _changes: object) => expense())
    return { convert, updateExpense }
  }

  it('reconverts with the rate of the purchase day when the amount changes', async () => {
    const deps = setup()
    const row = expense()

    await applyExpenseEdit(deps, row, editedFields(row, { amount: 20 }, tz))

    expect(deps.convert).toHaveBeenCalledWith(20, 'EUR', '2026-12-09')
    expect(deps.updateExpense).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ originalAmount: '20.00', baseAmount: '120.00', exchangeRate: '6' }),
    )
  })

  it('stores a failed conversion as pending', async () => {
    const deps = setup()
    deps.convert.mockResolvedValueOnce({ status: 'pending' } as never)
    const row = expense()

    await applyExpenseEdit(deps, row, editedFields(row, { currency: 'ARS' }, tz))

    expect(deps.updateExpense).toHaveBeenCalledWith(
      7,
      expect.objectContaining({
        baseAmount: null,
        exchangeRate: null,
        conversionStatus: 'pending',
      }),
    )
  })

  it('keeps the conversion when no money field changes', async () => {
    const deps = setup()
    const row = expense()

    await applyExpenseEdit(deps, row, editedFields(row, { category: 'transport' }, tz))

    expect(deps.convert).not.toHaveBeenCalled()
    expect(deps.updateExpense.mock.calls[0]?.[1]).not.toHaveProperty('baseAmount')
  })
})
