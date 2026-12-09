import { desc, lte } from 'drizzle-orm'
import type { Database } from './client.ts'
import { budgets } from './schema.ts'

/** Records a BRL budget from a month's first day ('YYYY-MM-01') on; earlier months keep theirs. */
export async function setBudget(
  db: Database['db'],
  input: { amount: string; effectiveFrom: string; userId: number },
) {
  await db.insert(budgets).values({
    monthlyAmount: input.amount,
    effectiveFrom: input.effectiveFrom,
    createdBy: input.userId,
  })
}

/**
 * The budget of the month starting on `monthStart` ('YYYY-MM-01'): the latest one effective on or
 * before it, the last set winning within the same month. Null when no budget was set by then.
 */
export async function getBudgetForMonth(db: Database['db'], monthStart: string) {
  const [row] = await db
    .select({ monthlyAmount: budgets.monthlyAmount, effectiveFrom: budgets.effectiveFrom })
    .from(budgets)
    .where(lte(budgets.effectiveFrom, monthStart))
    .orderBy(desc(budgets.effectiveFrom), desc(budgets.createdAt), desc(budgets.id))
    .limit(1)
  return row ?? null
}
