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
}

type ConfirmDeps = {
  sendMessage: (input: {
    chatId: number
    text: string
    replyToMessageId?: number
  }) => Promise<{ messageId: number }>
  setBotMessageId: (ids: number[], botMessageId: number) => Promise<void>
}

type Deps = ConfirmDeps & {
  convert: (amount: number, currency: string, day: string) => Promise<Conversion>
  insertExpenses: (rows: NewExpense[]) => Promise<unknown>
  findExpensesByMessage: (telegramUserMessageId: number) => Promise<StoredExpense[]>
}

/**
 * Replies once to the user's message with the stored rows that have no bot message yet, then marks
 * those rows with the reply's id. Does nothing when every row was already answered.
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

  const { messageId } = await deps.sendMessage({
    chatId: message.chatId,
    text: buildConfirmation(unreplied),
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
    const usageDay = item.date ?? localDay(purchasedAt, timezone)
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
      usageStart: usageDay,
      usageEnd: usageDay,
      telegramUserMessageId: message.messageId,
      itemIndex,
    })
  }

  await deps.insertExpenses(rows)
  const stored = await deps.findExpensesByMessage(message.messageId)
  await confirmExpenses(deps, message, stored)
}
