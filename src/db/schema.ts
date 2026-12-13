// Drizzle table definitions live here. `pnpm db:generate` diffs this file into ./drizzle.
import { sql } from 'drizzle-orm'
import {
  bigint,
  char,
  check,
  date,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'
import { CATEGORIES } from '../expenses/categories.ts'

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

export const expenseCategory = pgEnum('expense_category', CATEGORIES)

/** Pending means no rate was found yet; the BRL fields stay empty until a later retry converts it. */
export const conversionStatus = pgEnum('conversion_status', ['converted', 'pending'])

/** One row per expense item; a message listing several expenses yields one row per item_index. */
export const expenses = pgTable(
  'expenses',
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    // Money stays a decimal string so amounts never pass through binary floats.
    originalAmount: numeric('original_amount', { precision: 14, scale: 2 }).notNull(),
    originalCurrency: char('original_currency', { length: 3 }).notNull(),
    baseAmount: numeric('base_amount', { precision: 14, scale: 2 }),
    exchangeRate: numeric('exchange_rate', { precision: 18, scale: 8 }),
    conversionStatus: conversionStatus('conversion_status').notNull(),
    category: expenseCategory().notNull(),
    description: text().notNull(),
    purchasedAt: timestamp('purchased_at', { withTimezone: true }).notNull(),
    // Local days in the group's timezone, fixed at logging time.
    usageStart: date('usage_start').notNull(),
    usageEnd: date('usage_end').notNull(),
    telegramUserMessageId: bigint('telegram_user_message_id', { mode: 'number' }).notNull(),
    itemIndex: smallint('item_index').notNull().default(0),
    telegramBotMessageId: bigint('telegram_bot_message_id', { mode: 'number' }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // A redelivered message hits the same keys, so each item is stored once.
    uniqueIndex('expenses_message_item_unique').on(table.telegramUserMessageId, table.itemIndex),
    check('expenses_usage_period_order', sql`${table.usageEnd} >= ${table.usageStart}`),
    check(
      'expenses_conversion_fields',
      sql`(${table.conversionStatus} = 'converted' and ${table.baseAmount} is not null and ${table.exchangeRate} is not null)
        or (${table.conversionStatus} = 'pending' and ${table.baseAmount} is null and ${table.exchangeRate} is null)`,
    ),
  ],
)

/** Group-wide settings: always exactly one row, seeded with the default timezone by its migration. */
export const settings = pgTable(
  'settings',
  {
    id: smallint().primaryKey().default(1),
    // IANA name as the runtime resolves it, e.g. 'America/Sao_Paulo'.
    timezone: text().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: integer('updated_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [check('settings_single_row', sql`${table.id} = 1`)],
)

/** Daily rates as BRL per one unit of the currency (EUR 6.25 means 1 EUR = 6.25 BRL). */
export const exchangeRates = pgTable(
  'exchange_rates',
  {
    date: date().notNull(),
    currency: char({ length: 3 }).notNull(),
    rateToBrl: numeric('rate_to_brl', { precision: 18, scale: 8 }).notNull(),
    source: text().notNull().default('frankfurter'),
  },
  (table) => [primaryKey({ columns: [table.date, table.currency] })],
)

/** Monthly budgets in BRL. A month's budget is the latest one effective on or before its first day. */
export const budgets = pgTable(
  'budgets',
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    monthlyAmount: numeric('monthly_amount', { precision: 14, scale: 2 }).notNull(),
    baseCurrency: char('base_currency', { length: 3 }).notNull().default('BRL'),
    effectiveFrom: date('effective_from').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    // The message that set it, so a redelivered message stores it once.
    telegramUserMessageId: bigint('telegram_user_message_id', { mode: 'number' })
      .notNull()
      .unique(),
  },
  (table) => [
    check('budgets_amount_positive', sql`${table.monthlyAmount} > 0`),
    check('budgets_effective_from_month_start', sql`extract(day from ${table.effectiveFrom}) = 1`),
  ],
)

/** Months whose 80% budget alert was already sent; a row is never removed, so an alert is not re-armed. */
export const budgetAlerts = pgTable('budget_alerts', {
  // The month's first day ('YYYY-MM-01').
  month: date().primaryKey(),
  sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
})

export const pendingRequestType = pgEnum('pending_request_type', [
  'currency',
  'dates',
  'confirm_delete',
  'choose_expense',
  'stay',
])

/** A question the bot asked and is waiting on; a reply to it after expires_at is a new message. */
export const pendingRequests = pgTable('pending_requests', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  userId: integer('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  type: pendingRequestType().notNull(),
  originalMessage: text('original_message').notNull(),
  // When the question's message was sent; the expense it completes is dated by it.
  originalSentAt: timestamp('original_sent_at', { withTimezone: true }).notNull(),
  telegramBotMessageId: bigint('telegram_bot_message_id', { mode: 'number' }).notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  // What the question is about, e.g. the expense ids a confirm_delete would delete; validated on read.
  payload: jsonb(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

/**
 * Each person's whole-percent share of the expenses from a month on. One split is the rows of one
 * message; a month's split is the latest one effective on or before its first day.
 */
export const splits = pgTable(
  'splits',
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    percent: smallint().notNull(),
    effectiveFrom: date('effective_from').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    // The message that set it, so a redelivered message stores it once.
    telegramUserMessageId: bigint('telegram_user_message_id', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('splits_message_user_unique').on(table.telegramUserMessageId, table.userId),
    check('splits_percent_range', sql`${table.percent} between 0 and 100`),
    check('splits_effective_from_month_start', sql`extract(day from ${table.effectiveFrom}) = 1`),
  ],
)
