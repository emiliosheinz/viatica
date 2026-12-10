import { formatAmount } from '../expenses/replies.ts'
import { daysInMonth, localDay, monthBounds, monthOf } from '../time/timezone.ts'
import { type Allocatable, allocate, toCents } from './allocation.ts'
import { monthLabel } from './budgets.ts'

/** What can still be spent today, in integer cents; leftToday is negative when today is overspent. */
export type DailyBalance = { dailyLimit: number; spentToday: number; leftToday: number }

/**
 * The month budget minus everything allocated to the month on other days, spread over the days from
 * today to month end. The limit rounds toward minus infinity so it never overstates what is left.
 */
export function computeDailyBalance(input: {
  budget: string
  expenses: Allocatable[]
  today: string
}): DailyBalance {
  const { budget, expenses, today } = input
  const { monthStart, monthEnd } = monthBounds(monthOf(today))
  const sum = (from: string, to: string) =>
    expenses.reduce((total, expense) => total + allocate(expense, from, to), 0)
  const spentToday = sum(today, today)
  const others = sum(monthStart, monthEnd) - spentToday
  const remainingDays = daysInMonth(today) - Number(today.slice(8)) + 1
  const dailyLimit = Math.floor((toCents(budget) - others) / remainingDays)
  return { dailyLimit, spentToday, leftToday: dailyLimit - spentToday }
}

/** 'R$ 1.234,50' for cents; the sign is dropped. */
export const reais = (cents: number) => `R$ ${formatAmount((Math.abs(cents) / 100).toFixed(2))}`

/** The confirmation's balance line; null means no budget is set for the month. */
export function balanceLine(balance: DailyBalance | null) {
  if (balance === null) return 'Nenhum orçamento definido'
  if (balance.leftToday < 0) {
    return `Limite de hoje excedido em ${reais(balance.leftToday)}; os próximos dias foram reduzidos.`
  }
  return `Restam hoje: ${reais(balance.leftToday)}`
}

type BalanceDeps = {
  getTimezone: () => Promise<string>
  getBudgetForMonth: (monthStart: string) => Promise<{ monthlyAmount: string } | null>
  findMonthExpenses: (monthStart: string, monthEnd: string) => Promise<Allocatable[]>
}

/**
 * Today's balance plus what is left of the month budget (cents, negative when over budget), the
 * month's budget and what it has committed, and the daily limit from tomorrow on while today is
 * overspent (null when there is no such limit to state).
 */
export type Balance = {
  day: DailyBalance
  monthLeft: number
  month: string
  budget: number
  allocated: number
  nextDayLimit: number | null
}

/** A month's budget, its expenses and the cents they allocate to it; null when it has no budget. */
async function loadMonth(deps: BalanceDeps, month: string) {
  const { monthStart, monthEnd } = monthBounds(month)
  const budget = await deps.getBudgetForMonth(monthStart)
  if (!budget) return null
  const expenses = await deps.findMonthExpenses(monthStart, monthEnd)
  const allocated = expenses.reduce(
    (total, expense) => total + allocate(expense, monthStart, monthEnd),
    0,
  )
  return { budget: budget.monthlyAmount, expenses, allocated }
}

/** The balance of the local day `now` falls on, or null when that month has no budget. */
export async function getBalance(deps: BalanceDeps, now: Date): Promise<Balance | null> {
  const today = localDay(now, await deps.getTimezone())
  const balance = await balanceOn(deps, today)
  if (!balance) return null
  return { ...balance, nextDayLimit: await nextDayLimit(deps, today, balance) }
}

/**
 * The daily limit for the rest of the month while today is overspent, as tomorrow's own limit so the
 * figure matches what the bot reports tomorrow. Null when today is not overspent, today is the last
 * day of the month or the month itself is over budget.
 */
async function nextDayLimit(deps: BalanceDeps, today: string, balance: DayBalance) {
  const daysAfterToday = daysInMonth(today) - Number(today.slice(8))
  if (balance.day.leftToday >= 0 || daysAfterToday === 0 || balance.monthLeft < 0) return null
  const tomorrow = `${today.slice(0, 8)}${String(Number(today.slice(8)) + 1).padStart(2, '0')}`
  return (await balanceOn(deps, tomorrow))?.day.dailyLimit ?? null
}

type DayBalance = Omit<Balance, 'nextDayLimit'>

async function balanceOn(deps: BalanceDeps, today: string): Promise<DayBalance | null> {
  const loaded = await loadMonth(deps, monthOf(today))
  if (!loaded) return null
  return {
    day: computeDailyBalance({ budget: loaded.budget, expenses: loaded.expenses, today }),
    monthLeft: toCents(loaded.budget) - loaded.allocated,
    month: monthOf(today),
    budget: toCents(loaded.budget),
    allocated: loaded.allocated,
  }
}

/** A month's budget and what its expenses already take from it, in cents; no daily figure. */
export type MonthBalance = { month: string; budget: number; allocated: number }

/** The balance of `month` ('YYYY-MM') as a whole, or null when it has no budget. */
export async function getMonthBalance(
  deps: BalanceDeps,
  month: string,
): Promise<MonthBalance | null> {
  const loaded = await loadMonth(deps, month)
  return loaded && { month, budget: toCents(loaded.budget), allocated: loaded.allocated }
}

const monthLine = (monthLeft: number) =>
  monthLeft < 0
    ? `Orçamento do mês excedido em ${reais(monthLeft)}`
    : `Restam no mês: ${reais(monthLeft)}`

/** The answer to 'how much is left in January?': the month's budget, what is committed and what is left. */
export function monthBalanceReply(month: string, balance: MonthBalance | null) {
  const label = monthLabel(month)
  if (balance === null) return `Nenhum orçamento definido para ${label}`
  const left = balance.budget - balance.allocated
  return [
    `Orçamento de ${label}: ${reais(balance.budget)}`,
    `Já comprometido: ${reais(balance.allocated)}`,
    monthLine(left),
  ].join('\n')
}

/** Today's balance alone, for confirmations; null when that month has no budget. */
export async function getDailyBalance(deps: BalanceDeps, now: Date) {
  return (await getBalance(deps, now))?.day ?? null
}

const newLimitLine = (limit: number) => `Novo limite diário até o fim do mês: ${reais(limit)}`

/**
 * The answer to 'how much is left?': today's line, the month's, the new daily limit while today is
 * overspent, then the month's budget and what is committed.
 */
export function balanceReply(balance: Balance | null) {
  if (balance === null) return balanceLine(null)
  return [
    balanceLine(balance.day),
    monthLine(balance.monthLeft),
    ...(balance.nextDayLimit === null ? [] : [newLimitLine(balance.nextDayLimit)]),
    `Orçamento de ${monthLabel(balance.month)}: ${reais(balance.budget)} · já comprometido: ${reais(balance.allocated)}`,
  ].join('\n')
}

/**
 * The balance lines that close a confirmation of `rows` (the expenses just saved, edited or none for a
 * deletion), always ending with the month line. While today is overspent, today's line gives way to
 * the daily limit left for the rest of the month, and the excess is named only when a row counts on
 * today: an expense for another day leaves today's excess as it was, so it is not repeated.
 */
export async function confirmationBalance(
  deps: BalanceDeps,
  rows: Allocatable[],
  now: Date,
): Promise<string[]> {
  const today = localDay(now, await deps.getTimezone())
  const balance = await balanceOn(deps, today)
  if (balance === null) return [balanceLine(null)]
  const { day, monthLeft } = balance
  if (day.leftToday >= 0) return [balanceLine(day), monthLine(monthLeft)]
  const lines = rows.some((row) => allocate(row, today, today) > 0)
    ? [`Limite de hoje excedido em ${reais(day.leftToday)}`, monthLine(monthLeft)]
    : [monthLine(monthLeft)]
  const next = await nextDayLimit(deps, today, balance)
  if (next !== null) lines.push(newLimitLine(next))
  return lines
}
