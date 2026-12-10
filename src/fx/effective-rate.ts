import type { StoredExpense } from '../db/expenses.ts'

/**
 * The BRL fields of a foreign-currency expense whose charge in reais is known: the amount charged and
 * the effective rate it implies, card spread and IOF included. Throws for a non-positive amount and
 * for BRL expenses, which have no rate to correct.
 */
export function applyBrlCorrection(
  expense: Pick<StoredExpense, 'originalAmount' | 'originalCurrency'>,
  brlAmount: number,
) {
  if (!(brlAmount > 0)) throw new RangeError(`BRL correction must be positive, got ${brlAmount}`)
  if (expense.originalCurrency === 'BRL') throw new Error('A BRL expense has no rate to correct')
  return {
    baseAmount: brlAmount.toFixed(2),
    exchangeRate: (brlAmount / Number(expense.originalAmount)).toFixed(8),
    conversionStatus: 'converted' as const,
  }
}
