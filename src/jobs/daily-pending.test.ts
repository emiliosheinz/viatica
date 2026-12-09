import { afterEach, describe, expect, it, vi } from 'vitest'
import { convertPendingExpenses } from './daily.ts'

const expense = (id: number) => ({
  id,
  originalAmount: '10.00',
  originalCurrency: 'EUR',
  purchasedAt: new Date('2026-12-08T15:00:00Z'),
})

afterEach(() => vi.restoreAllMocks())

describe('convertPendingExpenses', () => {
  it('keeps converting the rest when one expense fails, and logs the failure', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const convert = vi.fn(async (amount: number) => {
      if (convert.mock.calls.length === 1) throw new Error('rate lookup failed')
      return { status: 'converted' as const, baseAmount: amount * 6, rate: 6 }
    })
    const markConverted = vi.fn(async ({ id }: { id: number }) => {
      if (id === 2) throw new Error('update failed')
      return true
    })

    const converted = await convertPendingExpenses({
      findPending: async () => [expense(1), expense(2), expense(3)],
      convert,
      markConverted,
    })

    expect(converted).toBe(1)
    expect(markConverted).toHaveBeenCalledTimes(2)
    expect(markConverted).toHaveBeenLastCalledWith(expense(3), {
      status: 'converted',
      baseAmount: 60,
      rate: 6,
    })
    expect(error).toHaveBeenCalledTimes(2)
  })

  it('leaves an expense pending when its conversion is still pending', async () => {
    const markConverted = vi.fn(async () => true)

    const converted = await convertPendingExpenses({
      findPending: async () => [expense(1)],
      convert: async () => ({ status: 'pending' }),
      markConverted,
    })

    expect(converted).toBe(0)
    expect(markConverted).not.toHaveBeenCalled()
  })

  it('converts with the UTC day the expense was bought', async () => {
    const convert = vi.fn(async () => ({ status: 'pending' as const }))

    await convertPendingExpenses({
      findPending: async () => [
        { ...expense(1), purchasedAt: new Date('1990-04-02T23:30:00-03:00') },
      ],
      convert,
      markConverted: async () => true,
    })

    expect(convert).toHaveBeenCalledWith(10, 'EUR', '1990-04-03')
  })

  it('tries a currency and day that stayed pending only once per run', async () => {
    const convert = vi.fn(async (_amount: number, _currency: string, _day: string) => ({
      status: 'pending' as const,
    }))

    await convertPendingExpenses({
      findPending: async () => [expense(1), expense(2), { ...expense(3), originalCurrency: 'USD' }],
      convert,
      markConverted: async () => true,
    })

    expect(convert.mock.calls.map(([, currency]) => currency)).toEqual(['EUR', 'USD'])
  })

  it('does not count an expense that changed before it could be marked', async () => {
    const converted = await convertPendingExpenses({
      findPending: async () => [expense(1)],
      convert: async () => ({ status: 'converted', baseAmount: 60, rate: 6 }),
      markConverted: async () => false,
    })

    expect(converted).toBe(0)
  })
})
