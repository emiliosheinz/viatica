import { and, eq, gt, gte, inArray, isNull, lte, or } from 'drizzle-orm'
import type { Database } from './client.ts'
import { expenses, users } from './schema.ts'

export type NewExpense = Omit<typeof expenses.$inferInsert, 'telegramBotMessageId'>
export type StoredExpense = typeof expenses.$inferSelect

/**
 * Stores every item of a message in one statement, so a failing row leaves nothing behind.
 * Items whose (message, item index) already exist are skipped; the result holds only new rows.
 */
export async function insertExpenses(db: Database['db'], rows: NewExpense[]) {
  if (rows.length === 0) return []
  return db.insert(expenses).values(rows).onConflictDoNothing().returning()
}

/** All stored rows of a user message, replied to or not. */
export async function findExpensesByMessage(db: Database['db'], telegramUserMessageId: number) {
  return db.select().from(expenses).where(eq(expenses.telegramUserMessageId, telegramUserMessageId))
}

/** Marks the rows as answered by the bot message with this id. */
export async function setBotMessageId(db: Database['db'], ids: number[], botMessageId: number) {
  if (ids.length === 0) return
  await db
    .update(expenses)
    .set({ telegramBotMessageId: botMessageId })
    .where(inArray(expenses.id, ids))
}

/** Live converted rows whose usage overlaps monthStart..monthEnd ('YYYY-MM-DD', inclusive). */
export async function findMonthExpenses(db: Database['db'], monthStart: string, monthEnd: string) {
  return db
    .select({
      baseAmount: expenses.baseAmount,
      usageStart: expenses.usageStart,
      usageEnd: expenses.usageEnd,
    })
    .from(expenses)
    .where(
      and(
        isNull(expenses.deletedAt),
        eq(expenses.conversionStatus, 'converted'),
        lte(expenses.usageStart, monthEnd),
        gte(expenses.usageEnd, monthStart),
      ),
    )
}

/**
 * Live rows (deleted_at is null), converted or pending, used on a day of monthStart..monthEnd
 * ('YYYY-MM-DD', inclusive; a stay's nights, not its check-out day), with the author's name.
 */
export async function findMonthExpensesWithAuthor(
  db: Database['db'],
  monthStart: string,
  monthEnd: string,
) {
  return db
    .select({
      userName: users.name,
      category: expenses.category,
      baseAmount: expenses.baseAmount,
      usageStart: expenses.usageStart,
      usageEnd: expenses.usageEnd,
      conversionStatus: expenses.conversionStatus,
    })
    .from(expenses)
    .innerJoin(users, eq(users.id, expenses.userId))
    .where(
      and(
        isNull(expenses.deletedAt),
        lte(expenses.usageStart, monthEnd),
        // A stay's check-out day is not a night, so a stay leaving on the 1st is not in that month.
        or(
          gt(expenses.usageEnd, monthStart),
          and(eq(expenses.usageStart, expenses.usageEnd), eq(expenses.usageEnd, monthStart)),
        ),
      ),
    )
}
