import type { ExpenseChanges, StoredExpense } from '../db/expenses.ts'
import type { Conversion } from '../fx/convert.ts'
import { rateDay } from '../fx/convert.ts'
import { applyBrlCorrection } from '../fx/effective-rate.ts'
import { type Classification, SENDER_PAID } from '../llm/classify.ts'
import { localDay, monthOf } from '../time/timezone.ts'
import {
  cleanDescription,
  type ExpenseItem,
  findPayer,
  statedUsage,
  totalAmount,
} from './add-expenses.ts'
import { stayEnd } from './stay.ts'

export type EditChanges = NonNullable<Classification['changes']>

type EditedFields = Required<
  Pick<
    ExpenseChanges,
    | 'originalAmount'
    | 'originalCurrency'
    | 'category'
    | 'description'
    | 'purchasedAt'
    | 'usageStart'
    | 'usageEnd'
    | 'userId'
  >
>

/**
 * The user an edit's `paidBy` names: the sender for SENDER_PAID, else the one user `findPayer` matches.
 * Undefined, which keeps the stored payer, when the edit names nobody or no single user.
 */
export function payerOf(
  users: { id: number; name: string }[],
  paidBy: string | null | undefined,
  senderId: number,
) {
  if (!paidBy) return undefined
  if (paidBy === SENDER_PAID) return senderId
  return findPayer(users, paidBy)?.id
}

/** Whether the expense's usage starts in a month before the current local one; such expenses are locked. */
export function isClosedMonth(
  expense: Pick<StoredExpense, 'usageStart'>,
  now: Date,
  timezone: string,
) {
  return monthOf(expense.usageStart) < monthOf(localDay(now, timezone))
}

/**
 * The expense's fields once the changes apply. A new date moves a single-day usage that was the old
 * purchase day; a stated usage period replaces the old one unless it is invalid. `payerId` is the user
 * the edit says paid; without it the expense keeps its payer.
 */
export function editedFields(
  expense: StoredExpense,
  changes: EditChanges,
  timezone: string,
  payerId?: number,
): EditedFields {
  const purchasedAt = changes.date ? new Date(`${changes.date}T12:00:00Z`) : expense.purchasedAt
  // ponytail: a stated date is stored at noon UTC, so in zones at UTC+12 or later the old purchase day reads one day late and the usage stays put.
  const usageWasPurchaseDay =
    expense.usageStart === expense.usageEnd &&
    expense.usageStart === localDay(expense.purchasedAt, timezone)
  let usage = { usageStart: expense.usageStart, usageEnd: expense.usageEnd }
  if (changes.date && usageWasPurchaseDay) {
    usage = { usageStart: changes.date, usageEnd: changes.date }
  }
  if (changes.usageStart || changes.usageEnd || changes.duration) {
    // Stated days complete the period as the new date left it, not as it was stored.
    const usageStart = changes.usageStart ?? usage.usageStart
    const singleDay = changes.usageStart && usage.usageStart === usage.usageEnd
    const statedEnd =
      changes.usageEnd ?? (changes.duration ? stayEnd(usageStart, changes.duration) : null)
    const usageEnd = statedEnd ?? (singleDay ? usageStart : usage.usageEnd)
    const stated = statedUsage({ usageStart, usageEnd })
    // A new end or length alone never shrinks a period spanning days to end on or before its start;
    // a correction naming the start too ('foi só dia 20/04') still moves it.
    const collapses =
      !changes.usageStart &&
      usage.usageEnd > usage.usageStart &&
      stated &&
      stated.usageEnd <= stated.usageStart
    // A new start alone keeps the stored end, a full date: one it passes keeps the stored period
    // instead of rolling that end into the next year.
    const passesStoredEnd = !statedEnd && !singleDay && usageEnd <= usageStart
    usage = stated && !collapses && !passesStoredEnd ? stated : usage
  }
  // Reais charged for a foreign-currency expense correct its rate, never its currency.
  const correctsRate = changes.correctedBrlAmount != null && expense.originalCurrency !== 'BRL'
  // An amount in reais (stated as BRL, or the charge itself) is that charge, not a new foreign total.
  const amountInReais =
    correctsRate && (changes.currency === 'BRL' || changes.amount === changes.correctedBrlAmount)
  const currency = (amountInReais ? null : changes.currency) ?? expense.originalCurrency
  // Reais charged for a BRL expense are simply its new amount.
  const amount =
    (amountInReais ? null : changes.amount) ??
    (currency === 'BRL' ? changes.correctedBrlAmount : null)
  return {
    originalAmount: newAmount(expense, amount, changes.refundAmount) ?? expense.originalAmount,
    originalCurrency: currency,
    category: changes.category ?? expense.category,
    description: changes.description ?? expense.description,
    purchasedAt,
    ...usage,
    userId: payerId ?? expense.userId,
  }
}

/**
 * The stated new total, else the amount left after a partial refund ('YYYY.YY'). A refund that leaves
 * nothing is not a partial one, so it changes no amount.
 */
function newAmount(
  expense: StoredExpense,
  amount: number | null | undefined,
  refundAmount: number | null | undefined,
) {
  if (amount != null) return amount.toFixed(2)
  if (refundAmount == null) return undefined
  const cents = Math.round(Number(expense.originalAmount) * 100) - Math.round(refundAmount * 100)
  return cents > 0 ? (cents / 100).toFixed(2) : undefined
}

/**
 * Writes the edited fields to the expense. A charge in reais for a foreign-currency expense sets its
 * effective rate; otherwise it is reconverted with the rate of its purchase day when the amount,
 * currency or date changed. Undefined when the expense is gone or soft-deleted.
 */
export async function applyExpenseEdit(
  deps: {
    convert: (amount: number, currency: string, day: string) => Promise<Conversion>
    updateExpense: (id: number, changes: ExpenseChanges) => Promise<StoredExpense | undefined>
  },
  expense: StoredExpense,
  fields: EditedFields,
  correctedBrlAmount?: number | null,
) {
  if (correctedBrlAmount != null && fields.originalCurrency !== 'BRL') {
    return deps.updateExpense(expense.id, {
      ...fields,
      ...applyBrlCorrection(fields, correctedBrlAmount),
    })
  }
  const reconvert =
    fields.originalAmount !== expense.originalAmount ||
    fields.originalCurrency !== expense.originalCurrency ||
    fields.purchasedAt.getTime() !== expense.purchasedAt.getTime()
  if (!reconvert) return deps.updateExpense(expense.id, fields)

  const conversion = await deps.convert(
    Number(fields.originalAmount),
    fields.originalCurrency,
    rateDay(fields.purchasedAt),
  )
  return deps.updateExpense(expense.id, {
    ...fields,
    baseAmount: conversion.status === 'converted' ? conversion.baseAmount.toFixed(2) : null,
    exchangeRate: conversion.status === 'converted' ? String(conversion.rate) : null,
    conversionStatus: conversion.status,
  })
}

/** The changes that make the expense match a re-extracted item; a missing currency or period keeps the stored one. */
export function changesFromItem(
  expense: StoredExpense,
  item: ExpenseItem,
  timezone: string,
): EditChanges {
  return {
    amount: totalAmount(item),
    currency: item.currency,
    category: item.category,
    description: cleanDescription(item.description, item.category),
    // An item naming no payer was paid by its sender, as when it was added.
    paidBy: item.paidBy ?? SENDER_PAID,
    // The stored purchase moment stays unless the item names another day.
    date: item.date !== localDay(expense.purchasedAt, timezone) ? item.date : null,
    // A flight that names its day but no stay keeps the stored end; `editedFields` checks the order.
    ...(statedUsage(item) ??
      (item.flight && item.usageStart ? { usageStart: item.usageStart } : {})),
  }
}

/** Whether the edited fields equal what the expense already stores. */
export function isUnchanged(expense: StoredExpense, fields: EditedFields) {
  return (
    fields.originalAmount === expense.originalAmount &&
    fields.originalCurrency === expense.originalCurrency &&
    fields.category === expense.category &&
    fields.description === expense.description &&
    fields.purchasedAt.getTime() === expense.purchasedAt.getTime() &&
    fields.usageStart === expense.usageStart &&
    fields.usageEnd === expense.usageEnd &&
    fields.userId === expense.userId
  )
}
