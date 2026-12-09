/** The fields of an expense that decide which days its amount counts on. */
export type Allocatable = {
  /** BRL amount as stored ('3000.00'); null while the conversion is pending. */
  baseAmount: string | null
  /** First usage day, 'YYYY-MM-DD'. */
  usageStart: string
  /** Last usage day, 'YYYY-MM-DD'; for a stay, the check-out day. */
  usageEnd: string
}

const MS_PER_DAY = 86_400_000

function dayNumber(day: string) {
  const time = Date.parse(`${day}T00:00:00Z`)
  const valid =
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    !Number.isNaN(time) &&
    new Date(time).toISOString().slice(0, 10) === day
  if (!valid) {
    throw new RangeError(`Not a YYYY-MM-DD day: ${day}`)
  }
  return time / MS_PER_DAY
}

/** Cents of a decimal amount string with at most two decimals ('12.5' is 1250). */
export function toCents(amount: string) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(amount)
  if (!match) throw new RangeError(`Not an amount with at most two decimals: ${amount}`)
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
}

/**
 * The cents of an expense that count on the days `from`..`to` (both inclusive). A stay spreads over
 * its nights, usageStart up to the day before check-out, with leftover cents on the first nights so
 * the nights add up to the whole amount. A single-day expense counts fully on that day. A pending
 * expense counts 0.
 */
export function allocate(expense: Allocatable, from: string, to: string) {
  const start = dayNumber(expense.usageStart)
  const end = dayNumber(expense.usageEnd)
  if (end < start) throw new RangeError(`Usage ends before it starts: ${expense.usageEnd}`)
  const first = dayNumber(from)
  const last = dayNumber(to)
  if (expense.baseAmount === null) return 0

  const cents = toCents(expense.baseAmount)
  const nights = Math.max(1, end - start)
  const lo = Math.max(first, start) - start
  const hi = Math.min(last, start + nights - 1) - start
  if (lo > hi) return 0

  const share = Math.floor(cents / nights)
  const remainder = cents % nights
  // Nights 0..remainder-1 carry one extra cent; count how many of those fall in lo..hi.
  const extra = Math.max(0, Math.min(hi, remainder - 1) - lo + 1)
  return share * (hi - lo + 1) + extra
}
