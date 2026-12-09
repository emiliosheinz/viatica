// Drizzle table definitions live here. `pnpm db:generate` diffs this file into ./drizzle.
import { bigint, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core'

/** People allowed to use the bot. Rows are seeded by hand at go-live. */
export const users = pgTable('users', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  // Telegram ids use up to 52 bits, so a JS number holds them exactly.
  telegramUserId: bigint('telegram_user_id', { mode: 'number' }).notNull().unique(),
  name: text().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
})

/** Telegram update ids the webhook has claimed, so a redelivered update is handled once. */
export const processedUpdates = pgTable('processed_updates', {
  updateId: bigint('update_id', { mode: 'number' }).primaryKey(),
  processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
})
