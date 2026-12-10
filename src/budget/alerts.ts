import { localDay, monthBounds, monthOf } from '../time/timezone.ts'
import { type Allocatable, allocate, toCents } from './allocation.ts'
import { monthLabel } from './budgets.ts'
import { reais } from './daily-limit.ts'

type AlertDeps = {
  getTimezone: () => Promise<string>
  getBudgetForMonth: (monthStart: string) => Promise<{ monthlyAmount: string } | null>
  findMonthExpenses: (monthStart: string, monthEnd: string) => Promise<Allocatable[]>
  claimBudgetAlert: (monthStart: string) => Promise<boolean>
}

/** Months ('YYYY-MM') in which the expense allocates more than 0. */
export function usageMonths(expense: Allocatable) {
  const months: string[] = []
  let year = Number(expense.usageStart.slice(0, 4))
  let month = Number(expense.usageStart.slice(5, 7))
  for (let current = ''; current < monthOf(expense.usageEnd); ) {
    current = `${year}-${String(month).padStart(2, '0')}`
    const { monthStart, monthEnd } = monthBounds(current)
    if (allocate(expense, monthStart, monthEnd) > 0) months.push(current)
    year += month === 12 ? 1 : 0
    month = month === 12 ? 1 : month + 1
  }
  return months
}

/** The committed line of a future month; a null budget means none is set for it. */
export function futureMonthLine(month: string, committed: number, budget: string | null) {
  if (budget === null) return `Lançado para ${monthLabel(month)}: nenhum orçamento definido.`
  return `Lançado para ${monthLabel(month)}: ${reais(committed)} comprometidos de ${reais(toCents(budget))}.`
}

/** The line announcing that a month's committed amount reached 80% of its budget. */
export function alertLine(month: string, committed: number, budget: string) {
  return `Os gastos de ${monthLabel(month)} chegaram a 80% do orçamento (${reais(committed)} de ${reais(toCents(budget))}).`
}

/** Whether the committed cents are at least 80% of the budget. */
export function reachesAlert(committed: number, budget: string) {
  return committed * 5 >= toCents(budget) * 4
}

async function monthState(deps: AlertDeps, month: string) {
  const { monthStart, monthEnd } = monthBounds(month)
  const budget = (await deps.getBudgetForMonth(monthStart))?.monthlyAmount ?? null
  if (budget === null) return { budget, committed: 0 }
  const expenses = await deps.findMonthExpenses(monthStart, monthEnd)
  const committed = expenses.reduce((sum, e) => sum + allocate(e, monthStart, monthEnd), 0)
  return { budget, committed }
}

async function claimedAlert(
  deps: AlertDeps,
  month: string,
  state: { budget: string | null; committed: number },
) {
  if (state.budget === null || !reachesAlert(state.committed, state.budget)) return null
  if (!(await deps.claimBudgetAlert(`${month}-01`))) return null
  return alertLine(month, state.committed, state.budget)
}

/** The alert lines of the given months ('YYYY-MM'), each month alerting at most once ever. */
export async function checkBudgetAlerts(deps: AlertDeps, months: string[]) {
  const lines: string[] = []
  for (const month of months) {
    const line = await claimedAlert(deps, month, await monthState(deps, month))
    if (line) lines.push(line)
  }
  return lines
}

/**
 * The lines to add to a confirmation of `rows`: for every month from the current one on that a row
 * counts in, a committed line when the month is in the future, then the 80% alerts in month order.
 */
export async function budgetNotes(deps: AlertDeps, rows: Allocatable[], now: Date) {
  const current = monthOf(localDay(now, await deps.getTimezone()))
  const months = [...new Set(rows.flatMap(usageMonths))].filter((m) => m >= current).sort()
  const future: string[] = []
  const alerts: string[] = []
  for (const month of months) {
    const state = await monthState(deps, month)
    if (month > current) future.push(futureMonthLine(month, state.committed, state.budget))
    const alert = await claimedAlert(deps, month, state)
    if (alert) alerts.push(alert)
  }
  return [...future, ...alerts]
}

/** One line per distinct day before today (in the group's timezone) that the rows count for. */
export async function pastDayNotes(
  deps: Pick<AlertDeps, 'getTimezone'>,
  rows: Pick<Allocatable, 'usageStart'>[],
  now: Date,
) {
  const today = localDay(now, await deps.getTimezone())
  const days = [...new Set(rows.map((row) => row.usageStart))].filter((day) => day < today).sort()
  return days.map((day) => {
    const dayMonth = `${day.slice(8, 10)}/${day.slice(5, 7)}`
    return `Lançado para ${day.slice(0, 4) === today.slice(0, 4) ? dayMonth : `${dayMonth}/${day.slice(0, 4)}`}`
  })
}
