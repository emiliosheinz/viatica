import { allocate } from '../budget/allocation.ts'
import { daysInMonth, localDay, monthOf } from '../time/timezone.ts'
import { CATEGORIES, CATEGORY_LABELS_PT, type Category } from './categories.ts'
import { formatAmount } from './replies.ts'

/** One stored expense with its author's name, as the summary reads it. */
export type SummaryRow = {
  userName: string
  category: Category
  baseAmount: string | null
  usageStart: string
  usageEnd: string
  conversionStatus: 'converted' | 'pending'
}

/** Cents spent in one month, per person and per category; both lists omit zeros and add up to total. */
export type MonthSummary = {
  /** 'YYYY-MM'. */
  month: string
  total: number
  byUser: { name: string; cents: number }[]
  byCategory: { category: Category; cents: number }[]
  /** Expenses awaiting conversion; they add nothing to the totals. */
  pendingCount: number
}

const monthName = new Intl.DateTimeFormat('pt-BR', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})

const monthBounds = (month: string) => ({
  monthStart: `${month}-01`,
  monthEnd: `${month}-${String(daysInMonth(`${month}-01`)).padStart(2, '0')}`,
})

export const pendingLine = (count: number) =>
  count === 1 ? '1 gasto com conversão pendente' : `${count} gastos com conversão pendente`

export const reais = (cents: number) => `R$ ${formatAmount((cents / 100).toFixed(2))}`

/** Totals of `month` ('YYYY-MM'): each expense counts the share of its usage that falls in it. */
export function summarize(rows: SummaryRow[], month: string): MonthSummary {
  const { monthStart, monthEnd } = monthBounds(month)
  const users = new Map<string, number>()
  const categories = new Map<Category, number>()
  let total = 0
  let pendingCount = 0
  for (const row of rows) {
    if (row.conversionStatus === 'pending') {
      pendingCount++
      continue
    }
    const cents = allocate(row, monthStart, monthEnd)
    if (cents === 0) continue
    total += cents
    users.set(row.userName, (users.get(row.userName) ?? 0) + cents)
    categories.set(row.category, (categories.get(row.category) ?? 0) + cents)
  }
  return {
    month,
    total,
    byUser: [...users]
      .map(([name, cents]) => ({ name, cents }))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
    byCategory: CATEGORIES.flatMap((category) => {
      const cents = categories.get(category)
      return cents === undefined ? [] : [{ category, cents }]
    }),
    pendingCount,
  }
}

/**
 * The Portuguese reply for a month summary; 'Nenhum gasto neste mês.' when it has nothing to show, or
 * 'Nenhum gasto em janeiro de 2027.' when `named` says the message asked for another month.
 */
export function summaryReply(summary: MonthSummary, named = false) {
  const { month, total, byUser, byCategory, pendingCount } = summary
  const label = monthName.format(new Date(`${month}-01T00:00:00Z`))
  if (total === 0 && pendingCount === 0) {
    return named ? `Nenhum gasto em ${label}.` : 'Nenhum gasto neste mês.'
  }
  const lines = [`Resumo de ${label}`]
  lines.push(`Total: ${reais(total)}`)
  if (byUser.length > 0) {
    lines.push('Por pessoa:', ...byUser.map((u) => `${u.name}: ${reais(u.cents)}`))
  }
  if (byCategory.length > 0) {
    lines.push(
      'Por categoria:',
      ...byCategory.map((c) => `${CATEGORY_LABELS_PT[c.category]}: ${reais(c.cents)}`),
    )
  }
  if (pendingCount > 0) lines.push(pendingLine(pendingCount))
  return lines.join('\n')
}

/** What a question narrows the month to: one category and/or one person (a user's stored name). */
export type SummaryFilter = { category: Category | null; person: string | null }

/** 'Gastos de Ana com alimentação em abril de 2026: R$ 250,00', naming only the filter's parts. */
export function filteredSummaryReply(summary: MonthSummary, filter: SummaryFilter) {
  const { month, total, pendingCount } = summary
  const who = filter.person ? ` de ${filter.person}` : ''
  const what = filter.category ? ` com ${CATEGORY_LABELS_PT[filter.category]}` : ''
  const lines = [
    `Gastos${who}${what} em ${monthName.format(new Date(`${month}-01T00:00:00Z`))}: ${reais(total)}`,
  ]
  if (pendingCount > 0) lines.push(pendingLine(pendingCount))
  return lines.join('\n')
}

/**
 * The summary of `month` ('YYYY-MM'), by default the month of the group's local day at `now`; of the
 * filter's expenses only when given.
 */
export async function getMonthSummary(
  deps: {
    getTimezone: () => Promise<string>
    findMonthExpensesWithAuthor: (start: string, end: string) => Promise<SummaryRow[]>
  },
  now: Date,
  month?: string,
  filter?: SummaryFilter,
) {
  const target = month ?? monthOf(localDay(now, await deps.getTimezone()))
  const { monthStart, monthEnd } = monthBounds(target)
  const rows = await deps.findMonthExpensesWithAuthor(monthStart, monthEnd)
  return summarize(
    rows.filter(
      (row) =>
        (!filter?.category || row.category === filter.category) &&
        (!filter?.person || row.userName === filter.person),
    ),
    target,
  )
}
