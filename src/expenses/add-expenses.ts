import { z } from 'zod'
import type { NewExpense, StoredExpense } from '../db/expenses.ts'
import type { Conversion } from '../fx/convert.ts'
import { rateDay } from '../fx/convert.ts'
import type { TelegramMessage } from '../telegram/update.ts'
import { localDay, monthOf } from '../time/timezone.ts'
import { CATEGORY_LABELS_PT, type Category } from './categories.ts'
import { parseCurrency } from './parse-simple.ts'
import { amountLabel, buildConfirmation } from './replies.ts'
import { type Duration, stayEnd } from './stay.ts'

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
  /** `amount` is a price per night ('300 euros por noite'); the stored amount is that price times the nights of the stay. */
  perNight?: boolean | null
  /** The item is an air ticket; it counts over the stay it starts, from usageStart to the day they leave. */
  flight?: boolean | null
  /** How long a flight's stay lasts when the message gives a length instead of an end ('3 meses'). */
  duration?: Duration | null
  /** The user who paid, by name, when the message says it was not the sender; see `findPayer`. */
  paidBy?: string | null
}

const CURRENCY_SYMBOL = /^(?:r\$|us\$s?|u\$s?|€|£)/i
const AMOUNT_WORD = /^(?:r\$|us\$|u\$|€|£|\$)?\d+(?:[.,]\d+)*$/i

/**
 * The description without the amount and currency the LLM may have copied into it. Words are
 * dropped when they are a currency symbol ('€', 'R$30') or a currency word known to `parseCurrency`
 * next to an amount ('30 reais'), or an amount ('30', '25,90') next to one; 'Hotel Real' and amounts
 * elsewhere ('2 cafés') stay. Spaces collapse, and
 * when nothing is left the category's Portuguese label stands in: '🍕 30 reais' becomes '🍕',
 * '30 reais' becomes the label.
 */
export function cleanDescription(description: string, category: Category) {
  const words = description.split(/\s+/).filter(Boolean)
  const bare = words.map((word) => word.replace(/[.,;:!?]+$/, ''))
  const isCurrency = bare.map(
    (word) => parseCurrency(word) !== undefined || /^(?:r\$|us\$|u\$|€|£)\d/i.test(word),
  )
  const isAmount = bare.map((word) => AMOUNT_WORD.test(word))
  // A currency word goes only next to an amount ('30 reais'); 'Hotel Real' keeps its word. Symbols
  // ('R$', '€') and amounts with a symbol ('R$30') go anywhere.
  const kept = words.filter((word, i) => {
    if (!isCurrency[i]) return !(isAmount[i] && (isCurrency[i - 1] || isCurrency[i + 1]))
    return !(CURRENCY_SYMBOL.test(word) || isAmount[i - 1] || isAmount[i + 1])
  })
  const cleaned = kept.join(' ')
  return cleaned && !kept.every((word) => AMOUNT_WORD.test(word))
    ? cleaned
    : CATEGORY_LABELS_PT[category]
}

type User = { id: number; name: string }

const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .toLowerCase()

/**
 * The one user whose stored name, or its first word, is `name` ignoring case and accents; undefined
 * when none or several match, so the expense stays with the sender instead of a guess.
 */
export function findPayer(users: User[], name: string) {
  const wanted = fold(name)
  const matches = users.filter((user) => {
    const stored = fold(user.name)
    return stored === wanted || stored.split(/\s+/)[0] === wanted
  })
  return matches.length === 1 ? matches[0] : undefined
}

const usagePeriodSchema = z
  .object({ usageStart: z.iso.date(), usageEnd: z.iso.date() })
  .refine(({ usageStart, usageEnd }) => usageEnd >= usageStart, {
    message: 'usageEnd must not be before usageStart',
  })

/**
 * The item hints at a period it does not state validly: a vague one, or one `statedUsage` rejects.
 * A flight is never unclear here; `flightNeeds` says what it lacks.
 */
export function hasUnclearPeriod(item: ExpenseItem) {
  if (item.flight) return false
  return Boolean(
    item.periodVague || ((item.usageStart || item.perNight) && statedUsage(item) === null),
  )
}

/**
 * What a flight must still be told before it is saved: 'flight' when its outbound day is unknown
 * (the day and the stay are asked together), 'stay' when only a valid stay end is missing.
 * Undefined for a flight with a valid stay and for any other item.
 */
export function flightNeeds(item: ExpenseItem): 'flight' | 'stay' | undefined {
  if (!item.flight) return undefined
  if (!item.usageStart) return 'flight'
  return statedUsage(item) ? undefined : 'stay'
}

/**
 * The amount the item costs in total: a nightly price times the nights of its stated stay (check-out
 * exclusive, a same-day period is one night); any other amount as is. Computed in cents.
 */
export function totalAmount(item: ExpenseItem) {
  const usage = item.perNight ? statedUsage(item) : null
  if (!usage) return item.amount
  const nights = Math.max(1, daysBetween(usage.usageStart, usage.usageEnd))
  return (Math.round(item.amount * 100) * nights) / 100
}

// ponytail: a stay crossing New Year rarely runs longer than this; longer ones fall back to the purchase day.
const MAX_YEAR_CROSSING_DAYS = 92

/**
 * The usage period the item states, or null when it states none, a vague one or an invalid one (an end
 * before the start); the caller then uses the purchase day. An end that only lands before the start
 * because a yearless date was put in the wrong year ('28/12 to 05/01') moves to the next year.
 */
export function statedUsage(
  item: Pick<ExpenseItem, 'usageStart' | 'usageEnd' | 'periodVague' | 'flight' | 'duration'>,
) {
  // The bot asks for the dates of a vague or invalid period before saving, so one reaching here is a fallback to the purchase day.
  if (item.periodVague || !item.usageStart) return null
  const usageStart = item.usageStart
  // A flight's stay ends on the stated day they leave, else after its stated length; an end date wins.
  const flightEnd = item.duration ? stayEnd(usageStart, item.duration) : null
  if (item.flight && !item.usageEnd && !flightEnd) return null
  let usageEnd = item.usageEnd ?? flightEnd ?? usageStart
  if (usageEnd < usageStart) {
    const nextYearEnd = `${Number(usageEnd.slice(0, 4)) + 1}${usageEnd.slice(4)}`
    if (
      nextYearEnd >= usageStart &&
      daysBetween(usageStart, nextYearEnd) <= MAX_YEAR_CROSSING_DAYS
    ) {
      usageEnd = nextYearEnd
    }
  }
  // A flight's stay lasts at least one night, as its last day is the one they fly away.
  if (item.flight && usageEnd <= usageStart) return null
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
  /** The allowed users. Unwired, every expense is recorded under the sender and no payer is shown. */
  listUsers?: () => Promise<User[]>
  /** When given, every confirmation ends with the balance lines for the confirmed rows. */
  balanceLines?: (rows: StoredExpense[]) => Promise<string[]>
  /** When given, the budget lines for the confirmed rows (future-month and 80% alerts) follow the balance lines. */
  budgetNotes?: (rows: StoredExpense[]) => Promise<string[]>
  /** When given, a row not used exactly today (this month or earlier) shows its usage day or period. */
  getTimezone?: () => Promise<string>
  /** The server clock used with `getTimezone`; defaults to the real one. */
  now?: () => Date
}

/** 'DD/MM', with '/YYYY' when the year is not today's. */
function dayLabel(day: string, today: string) {
  const label = `${day.slice(8, 10)}/${day.slice(5, 7)}`
  return day.slice(0, 4) === today.slice(0, 4) ? label : `${label}/${day.slice(0, 4)}`
}

/** The usage day or 'start a end' of a row, or undefined when it is today or starts after this month. */
function usagePeriod(row: Pick<StoredExpense, 'usageStart' | 'usageEnd'>, today: string) {
  const { usageStart, usageEnd } = row
  if (monthOf(usageStart) > monthOf(today)) return undefined
  if (usageStart === usageEnd) return usageStart === today ? undefined : dayLabel(usageStart, today)
  return `${dayLabel(usageStart, today)} a ${dayLabel(usageEnd, today)}`
}

type Deps = ConfirmDeps & {
  convert: (amount: number, currency: string, day: string) => Promise<Conversion>
  insertExpenses: (rows: NewExpense[]) => Promise<unknown>
  findExpensesByMessage: (telegramUserMessageId: number) => Promise<StoredExpense[]>
}

function previousAmount(row: StoredExpense, previous: StoredExpense[]) {
  const old = previous.find((p) => p.id === row.id)
  if (!old) return undefined
  const same =
    old.originalCurrency === row.originalCurrency &&
    Number(old.originalAmount) === Number(row.originalAmount)
  return same ? undefined : amountLabel(old)
}

/**
 * The confirmation of the rows, naming the payer of rows not recorded under `senderId`, then the
 * balance lines and budget notes when their deps are wired.
 */
export async function confirmationText(
  deps: Pick<ConfirmDeps, 'balanceLines' | 'budgetNotes' | 'listUsers' | 'getTimezone' | 'now'>,
  rows: StoredExpense[],
  verb?: string,
  senderId?: number,
  /** The rows as they were before an edit; one whose amount or currency changed shows the old amount. */
  previous: StoredExpense[] = [],
) {
  const others = rows.some((row) => senderId !== undefined && row.userId !== senderId)
  const users = others && deps.listUsers ? await deps.listUsers() : []
  const today = deps.getTimezone
    ? localDay((deps.now ?? (() => new Date()))(), await deps.getTimezone())
    : undefined
  const named = rows.map((row) => ({
    ...row,
    period: today ? usagePeriod(row, today) : undefined,
    paidBy:
      row.userId === senderId ? undefined : users.find((user) => user.id === row.userId)?.name,
    before: previousAmount(row, previous),
  }))
  const lines = [buildConfirmation(named, verb)]
  if (deps.balanceLines) lines.push(...(await deps.balanceLines(rows)))
  if (deps.budgetNotes) lines.push(...(await deps.budgetNotes(rows)))
  return lines.join('\n')
}

/**
 * Replies once to the user's message with the stored rows that have no bot message yet, then marks
 * those rows with the reply's id, followed by the balance lines when the balance dep is wired. Does
 * nothing when every row was already answered.
 */
export async function confirmExpenses(
  deps: ConfirmDeps,
  message: Pick<TelegramMessage, 'chatId' | 'messageId'>,
  storedRows: StoredExpense[],
  /** The user who sent the message; rows recorded under someone else name them. */
  senderId?: number,
) {
  const unreplied = storedRows
    .filter((row) => row.telegramBotMessageId === null)
    .sort((a, b) => a.itemIndex - b.itemIndex)
  if (unreplied.length === 0) return

  const text = await confirmationText(deps, unreplied, undefined, senderId)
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
 * Converts every item to BRL, stores one row per item under its payer (the sender unless the item
 * names another user), then confirms the stored rows in one reply. Saves and sends nothing when any
 * item has no currency.
 */
export async function addExpenses(
  deps: Deps,
  input: { userId: number; message: TelegramMessage; items: ExpenseItem[]; timezone: string },
) {
  const { userId, message, items, timezone } = input
  if (items.some((item) => item.currency === null)) return

  const users = deps.listUsers && items.some((item) => item.paidBy) ? await deps.listUsers() : []
  const rows: NewExpense[] = []
  for (const [itemIndex, item] of items.entries()) {
    const currency = item.currency as string
    const purchasedAt = item.date ? new Date(`${item.date}T12:00:00Z`) : message.sentAt
    const amount = totalAmount(item)
    const conversion = await deps.convert(amount, currency, rateDay(purchasedAt))
    // A stated date is already the group's local day; deriving it from the noon-UTC stamp would land
    // on the next day in zones at UTC+12 or later.
    const purchaseDay = item.date ?? localDay(purchasedAt, timezone)
    const usage = statedUsage(item) ?? { usageStart: purchaseDay, usageEnd: purchaseDay }
    rows.push({
      userId: (item.paidBy && findPayer(users, item.paidBy)?.id) || userId,
      originalAmount: amount.toFixed(2),
      originalCurrency: currency,
      baseAmount: conversion.status === 'converted' ? conversion.baseAmount.toFixed(2) : null,
      exchangeRate: conversion.status === 'converted' ? String(conversion.rate) : null,
      conversionStatus: conversion.status,
      category: item.category,
      description: cleanDescription(item.description, item.category),
      purchasedAt,
      ...usage,
      telegramUserMessageId: message.messageId,
      itemIndex,
    })
  }

  await deps.insertExpenses(rows)
  const stored = await deps.findExpensesByMessage(message.messageId)
  await confirmExpenses(deps, message, stored, userId)
}
