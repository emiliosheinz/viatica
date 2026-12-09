import { formatAmount } from '../expenses/replies.ts'
import { daysInMonth, localDay, monthOf } from '../time/timezone.ts'
import { type Allocatable, allocate, toCents } from './allocation.ts'

/** What can still be spent today, in integer cents; leftToday is negative when today is overspent. */
export type DailyBalance = { dailyLimit: number; spentToday: number; leftToday: number }

const monthBounds = (today: string) => ({
  monthStart: `${monthOf(today)}-01`,
  monthEnd: `${monthOf(today)}-${String(daysInMonth(today)).padStart(2, '0')}`,
})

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
  const { monthStart, monthEnd } = monthBounds(today)
  const sum = (from: string, to: string) =>
    expenses.reduce((total, expense) => total + allocate(expense, from, to), 0)
  const spentToday = sum(today, today)
  const others = sum(monthStart, monthEnd) - spentToday
  const remainingDays = daysInMonth(today) - Number(today.slice(8)) + 1
  const dailyLimit = Math.floor((toCents(budget) - others) / remainingDays)
  return { dailyLimit, spentToday, leftToday: dailyLimit - spentToday }
}

const reais = (cents: number) => `R$ ${formatAmount((Math.abs(cents) / 100).toFixed(2))}`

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

/** Today's balance plus what is left of the month budget (cents, negative when over budget). */
export type Balance = { day: DailyBalance; monthLeft: number }

/** The balance of the local day `now` falls on, or null when that month has no budget. */
export async function getBalance(deps: BalanceDeps, now: Date): Promise<Balance | null> {
  const today = localDay(now, await deps.getTimezone())
  const { monthStart, monthEnd } = monthBounds(today)
  const budget = await deps.getBudgetForMonth(monthStart)
  if (!budget) return null
  const expenses = await deps.findMonthExpenses(monthStart, monthEnd)
  const allocated = expenses.reduce(
    (total, expense) => total + allocate(expense, monthStart, monthEnd),
    0,
  )
  return {
    day: computeDailyBalance({ budget: budget.monthlyAmount, expenses, today }),
    monthLeft: toCents(budget.monthlyAmount) - allocated,
  }
}

/** Today's balance alone, for confirmations; null when that month has no budget. */
export async function getDailyBalance(deps: BalanceDeps, now: Date) {
  return (await getBalance(deps, now))?.day ?? null
}

/** The answer to 'how much is left?': today's line, then the month's. */
export function balanceReply(balance: Balance | null) {
  if (balance === null) return balanceLine(null)
  const month =
    balance.monthLeft < 0
      ? `Orçamento do mês excedido em ${reais(balance.monthLeft)}`
      : `Restam no mês: ${reais(balance.monthLeft)}`
  return `${balanceLine(balance.day)}\n${month}`
}
