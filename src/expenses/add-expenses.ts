import { z } from 'zod'
import { balanceLine, type DailyBalance } from '../budget/daily-limit.ts'
import type { NewExpense, StoredExpense } from '../db/expenses.ts'
import type { Conversion } from '../fx/convert.ts'
import { rateDay } from '../fx/convert.ts'
import type { TelegramMessage } from '../telegram/update.ts'
import { localDay } from '../time/timezone.ts'
import type { Category } from './categories.ts'
import { buildConfirmation } from './replies.ts'

export type ExpenseItem = {
  amount: number
  currency: string | null
  category: Category
  description: string
  /** 'YYYY-MM-DD' the expense was made on; null means the message was sent that day. */
  date: string | null
  /** First local day the expense is used ('YYYY-MM-DD'): a stay's check-in, a flight's outbound day. */
  usageStart?: string | null
  /** Last usage day; a stay's check-out. Missing means the same day as usageStart. */
  usageEnd?: string | null
  /** The message hints at a period without giving its days ('Airbnb April'). */
  periodVague?: boolean | null
}

const usagePeriodSchema = z
  .object({ usageStart: z.iso.date(), usageEnd: z.iso.date() })
  .refine(({ usageStart, usageEnd }) => usageEnd >= usageStart, {
    message: 'usageEnd must not be before usageStart',
  })

/** The item hints at a period it does not state validly: a vague one, or one `statedUsage` rejects. */
export function hasUnclearPeriod(item: ExpenseItem) {
  return Boolean(item.periodVague || (item.usageStart && statedUsage(item) === null))
}

// ponytail: a stay crossing New Year rarely runs longer than this; longer ones fall back to the purchase day.
const MAX_YEAR_CROSSING_DAYS = 92

/**
 * The usage period the item states, or null when it states none, a vague one or an invalid one (an end
 * before the start); the caller then uses the purchase day. An end that only lands before the start
 * because a yearless date was put in the wrong year ('28/12 to 05/01') moves to the next year.
 */
export function statedUsage(item: Pick<ExpenseItem, 'usageStart' | 'usageEnd' | 'periodVague'>) {
  // The bot asks for the dates of a vague or invalid period before saving, so one reaching here is a fallback to the purchase day.
  if (item.periodVague || !item.usageStart) return null
  const usageStart = item.usageStart
  let usageEnd = item.usageEnd ?? usageStart
  if (usageEnd < usageStart) {
    const nextYearEnd = `${Number(usageEnd.slice(0, 4)) + 1}${usageEnd.slice(4)}`
    if (
      nextYearEnd >= usageStart &&
      daysBetween(usageStart, nextYearEnd) <= MAX_YEAR_CROSSING_DAYS
    ) {
      usageEnd = nextYearEnd
    }
  }
  const parsed = usagePeriodSchema.safeParse({ usageStart, usageEnd })
  return parsed.success ? parsed.data : null
}

function daysBetween(from: string, to: string) {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000
}

type ConfirmDeps = {
  sendMessage: (input: {
    chatId: number
    text: string
    replyToMessageId?: number
  }) => Promise<{ messageId: number }>
  setBotMessageId: (ids: number[], botMessageId: number) => Promise<void>
  /** When given, every confirmation ends with the balance line; null means no budget for the month. */
  getDailyBalance?: () => Promise<DailyBalance | null>
  /** When given, the budget lines for the confirmed rows (future-month and 80% alerts) follow the balance line. */
  budgetNotes?: (rows: StoredExpense[]) => Promise<string[]>
}

type Deps = ConfirmDeps & {
  convert: (amount: number, currency: string, day: string) => Promise<Conversion>
  insertExpenses: (rows: NewExpense[]) => Promise<unknown>
  findExpensesByMessage: (telegramUserMessageId: number) => Promise<StoredExpense[]>
}

/** The confirmation of the rows, then the balance line and budget notes when their deps are wired. */
export async function confirmationText(
  deps: Pick<ConfirmDeps, 'getDailyBalance' | 'budgetNotes'>,
  rows: StoredExpense[],
  verb?: string,
) {
  const lines = [buildConfirmation(rows, verb)]
  if (deps.getDailyBalance) lines.push(balanceLine(await deps.getDailyBalance()))
  if (deps.budgetNotes) lines.push(...(await deps.budgetNotes(rows)))
  return lines.join('\n')
}

/**
 * Replies once to the user's message with the stored rows that have no bot message yet, then marks
 * those rows with the reply's id, followed by the balance line when the balance dep is wired. Does
 * nothing when every row was already answered.
 */
export async function confirmExpenses(
  deps: ConfirmDeps,
  message: Pick<TelegramMessage, 'chatId' | 'messageId'>,
  storedRows: StoredExpense[],
) {
  const unreplied = storedRows
    .filter((row) => row.telegramBotMessageId === null)
    .sort((a, b) => a.itemIndex - b.itemIndex)
  if (unreplied.length === 0) return

  const text = await confirmationText(deps, unreplied)
  const { messageId } = await deps.sendMessage({
    chatId: message.chatId,
    text,
    replyToMessageId: message.messageId,
  })
  await deps.setBotMessageId(
    unreplied.map((row) => row.id),
    messageId,
  )
}

/**
 * Converts every item to BRL, stores one row per item, then confirms the stored rows in one reply.
 * Saves and sends nothing when any item has no currency.
 */
export async function addExpenses(
  deps: Deps,
  input: { userId: number; message: TelegramMessage; items: ExpenseItem[]; timezone: string },
) {
  const { userId, message, items, timezone } = input
  if (items.some((item) => item.currency === null)) return

  const rows: NewExpense[] = []
  for (const [itemIndex, item] of items.entries()) {
    const currency = item.currency as string
    const purchasedAt = item.date ? new Date(`${item.date}T12:00:00Z`) : message.sentAt
    const conversion = await deps.convert(item.amount, currency, rateDay(purchasedAt))
    // A stated date is already the group's local day; deriving it from the noon-UTC stamp would land
    // on the next day in zones at UTC+12 or later.
    const purchaseDay = item.date ?? localDay(purchasedAt, timezone)
    const usage = statedUsage(item) ?? { usageStart: purchaseDay, usageEnd: purchaseDay }
    rows.push({
      userId,
      originalAmount: item.amount.toFixed(2),
      originalCurrency: currency,
      baseAmount: conversion.status === 'converted' ? conversion.baseAmount.toFixed(2) : null,
      exchangeRate: conversion.status === 'converted' ? String(conversion.rate) : null,
      conversionStatus: conversion.status,
      category: item.category,
      description: item.description,
      purchasedAt,
      ...usage,
      telegramUserMessageId: message.messageId,
      itemIndex,
    })
  }

  await deps.insertExpenses(rows)
  const stored = await deps.findExpensesByMessage(message.messageId)
  await confirmExpenses(deps, message, stored)
}
