import { monthLabel } from '../budget/budgets.ts'
import type { Share, Split } from '../db/splits.ts'
import { SENDER_PAID } from '../llm/classify.ts'
import { findPayer } from './add-expenses.ts'
import { formatAmount } from './replies.ts'
import { type MonthSummary, pendingLine } from './summary.ts'

type User = { id: number; name: string }

/** A share as the message states it: a person's name, SENDER_PAID for the sender, or null when unnamed. */
export type StatedShare = { person: string | null; percent: number }

/**
 * Each registered user's share, oldest user first. The one user the message leaves out gets what is
 * left of 100%. `who` when a person is unnamed, unknown, named twice or more than one is left out;
 * `sum` when the shares do not add up to 100%.
 */
export function resolveSplit(
  users: User[],
  stated: StatedShare[],
  senderId: number,
): { shares: Share[] } | { error: 'who' } | { error: 'sum'; sum: number } {
  const named = new Map<number, number>()
  for (const { person, percent } of stated) {
    const userId = person === SENDER_PAID ? senderId : person && findPayer(users, person)?.id
    if (!userId || named.has(userId)) return { error: 'who' }
    named.set(userId, percent)
  }
  const sum = [...named.values()].reduce((total, percent) => total + percent, 0)
  const missing = users.filter((user) => !named.has(user.id))
  if (missing.length > 1) return { error: 'who' }
  const [left] = missing
  if (left && sum <= 100) named.set(left.id, 100 - sum)
  if (left && sum > 100) return { error: 'sum', sum }
  if (!left && sum !== 100) return { error: 'sum', sum }
  return { shares: users.map((user) => ({ userId: user.id, percent: named.get(user.id) ?? 0 })) }
}

/** The first word of the stored name of the user who is not the sender, for the reply examples. */
export function otherName(users: User[], senderId: number) {
  const other = users.find((user) => user.id !== senderId)
  return other?.name.split(/\s+/)[0] ?? ''
}

const example = (other: string) => `eu pago 70% e ${other} 30%`

/** Each share by name, oldest user first: 'Emilio 70%, Duda 30%'. */
function sharesLabel(users: User[], split: Split) {
  return split.shares
    .flatMap(({ userId, percent }) => {
      const user = users.find((candidate) => candidate.id === userId)
      return user ? [`${user.name} ${percent}%`] : []
    })
    .join(', ')
}

/** 'Divisão a partir de dezembro de 2026: Emilio 70%, Duda 30%.' */
export function splitSetReply(users: User[], split: Split) {
  return `Divisão a partir de ${monthLabel(split.effectiveFrom.slice(0, 7))}: ${sharesLabel(users, split)}.`
}

/** 'Divisão: Emilio 70%, Duda 30%.' */
export function splitReply(users: User[], split: Split) {
  return `Divisão: ${sharesLabel(users, split)}.`
}

export const whoQuestion = (other: string) =>
  `Quem paga cada parte? Envie com os nomes, ex.: ${example(other)}.`

export const splitSumReply = (sum: number) =>
  `As partes precisam somar 100% (somam ${sum}%). Nada foi salvo.`

export const splitMonthClosedReply = (other: string) =>
  `Não dá para mudar a divisão de meses já fechados. Envie a partir deste mês, ex.: ${example(other)}.`

export const splitMissingReply = (other: string) =>
  `Ainda não há divisão definida. Envie, ex.: ${example(other)}.`

const and = new Intl.ListFormat('pt-BR', { type: 'conjunction' })

const reais = (cents: number) => `R$ ${formatAmount((cents / 100).toFixed(2))}`

/**
 * Who pays next this month: the person furthest below their share of the month's total, or anyone
 * when each one's rounded percentage of it equals their share. Each figure follows `summary`.
 */
export function whoPaysReply(users: User[], split: Split, summary: MonthSummary) {
  const people = split.shares.flatMap(({ userId, percent }) => {
    const user = users.find((candidate) => candidate.id === userId)
    if (!user) return []
    const cents = summary.byUser.find((row) => row.name === user.name)?.cents ?? 0
    return [{ name: user.name, share: percent, cents }]
  })
  const { total } = summary
  const ratio = people.map((person) => person.share).join('/')
  const pending = summary.pendingCount > 0 ? [pendingLine(summary.pendingCount)] : []
  if (total === 0) {
    return [
      `Qualquer um pode pagar. Nenhum gasto neste mês; a divisão é ${ratio}.`,
      ...pending,
    ].join('\n')
  }
  const figures = people.map((person) => ({
    ...person,
    paidPercent: Math.round((person.cents * 100) / total),
    // Hundredths of a cent below the share, in integers.
    below: person.share * total - 100 * person.cents,
  }))
  const payer = figures.reduce((most, person) => (person.below > most.below ? person : most))
  const either = figures.every((person) => person.paidPercent === person.share)
  const paid = and.format(
    figures.map(
      (person, index) =>
        `${person.name}${index === 0 ? ' pagou' : ''} ${person.paidPercent}% (${reais(person.cents)})`,
    ),
  )
  const head = either ? 'Qualquer um pode pagar.' : `${payer.name} paga.`
  return [`${head} Este mês ${paid}; a divisão é ${ratio}.`, ...pending].join('\n')
}
