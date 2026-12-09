import { and, eq, isNull, sql } from 'drizzle-orm'
import type { Database } from './client.ts'
import { expenses } from './schema.ts'

/** Expenses still waiting for a BRL conversion, soft-deleted ones excluded. */
export async function findPendingExpenses(db: Database['db']) {
  return db
    .select({
      id: expenses.id,
      originalAmount: expenses.originalAmount,
      originalCurrency: expenses.originalCurrency,
      purchasedAt: expenses.purchasedAt,
    })
    .from(expenses)
    .where(and(eq(expenses.conversionStatus, 'pending'), isNull(expenses.deletedAt)))
}

/**
 * Stores a conversion on an expense, only while it is still the pending, undeleted expense the
 * conversion was computed from. Returns false when it changed meanwhile and nothing was written.
 */
export async function markConverted(
  db: Database['db'],
  expense: { id: number; originalAmount: string; originalCurrency: string; purchasedAt: Date },
  conversion: { baseAmount: number; rate: number },
) {
  const updated = await db
    .update(expenses)
    .set({
      conversionStatus: 'converted',
      baseAmount: conversion.baseAmount.toFixed(2),
      exchangeRate: String(conversion.rate),
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(expenses.id, expense.id),
        eq(expenses.conversionStatus, 'pending'),
        isNull(expenses.deletedAt),
        eq(expenses.originalAmount, expense.originalAmount),
        eq(expenses.originalCurrency, expense.originalCurrency),
        eq(expenses.purchasedAt, expense.purchasedAt),
      ),
    )
    .returning({ id: expenses.id })
  return updated.length > 0
}
