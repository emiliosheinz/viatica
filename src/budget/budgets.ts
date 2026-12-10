import { formatAmount } from '../expenses/replies.ts'

/**
 * The first day ('YYYY-MM-01') of the month a budget starts, seen from `today` ('YYYY-MM-DD'): the
 * current month when none is named, the stated year when given, otherwise the month's next
 * occurrence, the current month included ('from January' in December is next January).
 */
export function budgetStart(today: string, month: number | null, year: number | null) {
  const currentYear = Number(today.slice(0, 4))
  const currentMonth = Number(today.slice(5, 7))
  if (month === null) return `${today.slice(0, 7)}-01`
  const startYear = year ?? (month >= currentMonth ? currentYear : currentYear + 1)
  return `${startYear}-${String(month).padStart(2, '0')}-01`
}

export const BUDGET_NOT_IN_REAIS =
  'O orçamento é sempre em reais. Envie o valor em reais, por exemplo: orçamento de 15 mil reais.'

const monthName = new Intl.DateTimeFormat('pt-BR', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})

/** 'abril de 2026' for '2026-04'. */
export function monthLabel(month: string) {
  return monthName.format(new Date(`${month}-01T00:00:00Z`))
}

/** 'Orçamento de R$ 15.000,00 por mês a partir de janeiro de 2027.' */
export function budgetSetReply(amount: string, effectiveFrom: string) {
  const month = monthLabel(effectiveFrom.slice(0, 7))
  return `Orçamento de R$ ${formatAmount(amount)} por mês a partir de ${month}.`
}
