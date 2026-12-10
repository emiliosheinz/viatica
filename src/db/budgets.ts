import { asc, desc, gt, lte, sql } from 'drizzle-orm'
import type { Database } from './client.ts'
import { budgets } from './schema.ts'

/**
 * Records a BRL budget from a month's first day ('YYYY-MM-01') on; earlier months keep theirs.
 * Returns the stored budget: the one already set by this message when it is a redelivery.
 */
export async function setBudget(
  db: Database['db'],
  input: { amount: string; effectiveFrom: string; userId: number; telegramUserMessageId: number },
) {
  const [row] = await db
    .insert(budgets)
    .values({
      monthlyAmount: input.amount,
      effectiveFrom: input.effectiveFrom,
      createdBy: input.userId,
      telegramUserMessageId: input.telegramUserMessageId,
    })
    // A no-op update, so RETURNING yields the existing row on a conflict.
    .onConflictDoUpdate({
      target: budgets.telegramUserMessageId,
      set: { telegramUserMessageId: sql`excluded.telegram_user_message_id` },
    })
    .returning({ monthlyAmount: budgets.monthlyAmount, effectiveFrom: budgets.effectiveFrom })
  if (!row) throw new Error('budget upsert returned no row')
  return row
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

/**
 * The budget taking over after `monthStart` ('YYYY-MM-01'): the earliest effective strictly after
 * it, the last set winning within its month. Null when none follows.
 */
export async function findNextBudget(db: Database['db'], monthStart: string) {
  const [row] = await db
    .select({ monthlyAmount: budgets.monthlyAmount, effectiveFrom: budgets.effectiveFrom })
    .from(budgets)
    .where(gt(budgets.effectiveFrom, monthStart))
    .orderBy(asc(budgets.effectiveFrom), desc(budgets.createdAt), desc(budgets.id))
    .limit(1)
  return row ?? null
}

/** Every budget record, by effective month then creation; the last set in a month is the one in force. */
export async function listBudgets(db: Database['db']) {
  return db
    .select({
      monthlyAmount: budgets.monthlyAmount,
      effectiveFrom: budgets.effectiveFrom,
      createdAt: budgets.createdAt,
    })
    .from(budgets)
    .orderBy(asc(budgets.effectiveFrom), asc(budgets.createdAt), asc(budgets.id))
}
