import { and, desc, eq, gt, gte, inArray, isNull, lte, or } from 'drizzle-orm'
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

/** Live rows the bot message with this id confirmed. */
export async function findExpensesByBotMessage(db: Database['db'], telegramBotMessageId: number) {
  return db
    .select()
    .from(expenses)
    .where(and(eq(expenses.telegramBotMessageId, telegramBotMessageId), isNull(expenses.deletedAt)))
}

export type ExpenseChanges = Partial<
  Pick<
    NewExpense,
    | 'originalAmount'
    | 'originalCurrency'
    | 'baseAmount'
    | 'exchangeRate'
    | 'conversionStatus'
    | 'category'
    | 'description'
    | 'purchasedAt'
    | 'usageStart'
    | 'usageEnd'
    | 'userId'
  >
>

/** Writes the changes to a live row and stamps updated_at; undefined when the row is missing or deleted. */
export async function updateExpense(db: Database['db'], id: number, changes: ExpenseChanges) {
  const [row] = await db
    .update(expenses)
    .set({ ...changes, updatedAt: new Date() })
    .where(and(eq(expenses.id, id), isNull(expenses.deletedAt)))
    .returning()
  return row
}

/** The author's latest live expenses (the whole group's without an author) created since `since` (all time when omitted), newest first. */
export async function findLatestExpenses(
  db: Database['db'],
  userId: number | undefined,
  limit: number,
  since?: Date,
) {
  return db
    .select()
    .from(expenses)
    .where(
      and(
        userId === undefined ? undefined : eq(expenses.userId, userId),
        isNull(expenses.deletedAt),
        since && gte(expenses.createdAt, since),
      ),
    )
    .orderBy(desc(expenses.createdAt), desc(expenses.id))
    .limit(limit)
}

/** The live rows with these ids. */
export async function findLiveExpensesByIds(db: Database['db'], ids: number[]) {
  if (ids.length === 0) return []
  return db
    .select()
    .from(expenses)
    .where(and(inArray(expenses.id, ids), isNull(expenses.deletedAt)))
}

/** Soft-deletes the live rows with these ids; already deleted rows keep their deleted_at. */
export async function softDeleteExpenses(db: Database['db'], ids: number[]) {
  if (ids.length === 0) return
  await db
    .update(expenses)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(and(inArray(expenses.id, ids), isNull(expenses.deletedAt)))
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
      id: expenses.id,
      userName: users.name,
      category: expenses.category,
      description: expenses.description,
      originalAmount: expenses.originalAmount,
      originalCurrency: expenses.originalCurrency,
      exchangeRate: expenses.exchangeRate,
      baseAmount: expenses.baseAmount,
      purchasedAt: expenses.purchasedAt,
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
