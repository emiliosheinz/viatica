import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoredExpense } from '../db/expenses.ts'
import { confirmationText } from './add-expenses.ts'

const base = {
  id: 10,
  userId: 7,
  originalAmount: '20.00',
  originalCurrency: 'BRL',
  baseAmount: '20.00',
  exchangeRate: '1',
  conversionStatus: 'converted',
  category: 'transport',
  description: 'uber',
  purchasedAt: new Date('2026-12-10T12:00:00Z'),
  usageStart: '2026-12-10',
  usageEnd: '2026-12-10',
  telegramUserMessageId: 4242,
  telegramBotMessageId: null,
  itemIndex: 0,
  deletedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
} as StoredExpense

const at = (usageStart: string, usageEnd = usageStart, extra: Partial<StoredExpense> = {}) =>
  ({ ...base, usageStart, usageEnd, ...extra }) as StoredExpense

const deps = { getTimezone: async () => 'UTC' }

describe('usage period in the confirmation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-10T12:00:00Z'))
  })
  afterEach(() => vi.useRealTimers())

  it('shows tomorrow when it is in the current month', async () => {
    expect(await confirmationText(deps, [at('2026-12-11')])).toBe(
      'Registrado: R$ 20,00 · transporte · uber · 11/12',
    )
  })

  it('shows the period of a stay', async () => {
    expect(await confirmationText(deps, [at('2026-12-20', '2026-12-25')])).toBe(
      'Registrado: R$ 20,00 · transporte · uber · 20/12 a 25/12',
    )
  })

  it('shows the period of a stay that ends next month', async () => {
    expect(await confirmationText(deps, [at('2026-12-28', '2027-01-03')])).toBe(
      'Registrado: R$ 20,00 · transporte · uber · 28/12 a 03/01/2027',
    )
  })

  it('marks only the line that is not today', async () => {
    expect(
      await confirmationText(deps, [
        at('2026-12-10', '2026-12-10', { description: 'café' }),
        at('2026-12-09'),
      ]),
    ).toBe(
      'Registrado: R$ 20,00 · transporte · café\nRegistrado: R$ 20,00 · transporte · uber · 09/12',
    )
  })

  it('leaves an item of today alone', async () => {
    expect(await confirmationText(deps, [at('2026-12-10')])).toBe(
      'Registrado: R$ 20,00 · transporte · uber',
    )
  })

  it('leaves an item of a future month to the budget line', async () => {
    expect(await confirmationText(deps, [at('2027-01-05')])).toBe(
      'Registrado: R$ 20,00 · transporte · uber',
    )
  })

  it('shows the year of a past year, before the conversion of a foreign amount', async () => {
    const eur = at('2025-11-20', '2025-11-20', {
      originalCurrency: 'EUR',
      originalAmount: '4.00',
      baseAmount: '24.00',
    })
    expect(await confirmationText(deps, [eur], 'Atualizado')).toBe(
      'Atualizado: 4,00 EUR · transporte · uber · 20/11/2025 · R$ 24,00',
    )
  })
})
