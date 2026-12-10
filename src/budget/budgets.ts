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

export const BUDGET_NOT_POSITIVE = 'O orçamento precisa ser maior que zero.'

const monthName = new Intl.DateTimeFormat('pt-BR', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})

/** 'abril de 2026' for '2026-04'. */
export function monthLabel(month: string) {
  return monthName.format(new Date(`${month}-01T00:00:00Z`))
}

/** 'Não dá para mudar ... a partir de dezembro.' for the current month '2026-12'. */
export function budgetMonthClosedReply(currentMonth: string) {
  const name = monthLabel(currentMonth).split(' ')[0]
  return `Não dá para mudar o orçamento de meses já fechados. Envie a partir deste mês, ex.: nosso orçamento é 15 mil a partir de ${name}.`
}

/**
 * 'Orçamento de R$ 15.000,00 por mês a partir de janeiro de 2027.' When a later budget `next` takes
 * over, it says how long this one lasts and which one follows.
 */
export function budgetSetReply(
  amount: string,
  effectiveFrom: string,
  next?: { monthlyAmount: string; effectiveFrom: string } | null,
) {
  const month = monthLabel(effectiveFrom.slice(0, 7))
  if (!next) return `Orçamento de R$ ${formatAmount(amount)} por mês a partir de ${month}.`
  const takeover = `a partir de ${monthLabel(next.effectiveFrom.slice(0, 7))} vale o de R$ ${formatAmount(next.monthlyAmount)}`
  const lastDate = new Date(`${next.effectiveFrom.slice(0, 7)}-01T00:00:00Z`)
  lastDate.setUTCMonth(lastDate.getUTCMonth() - 1)
  const until = monthLabel(lastDate.toISOString().slice(0, 7))
  const span = until === month ? `em ${month}` : `por mês de ${month} até ${until}`
  return `Orçamento de R$ ${formatAmount(amount)} ${span}; ${takeover}.`
}
