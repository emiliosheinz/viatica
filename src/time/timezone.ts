/**
 * Validates an IANA timezone name and returns it as the runtime spells it ('europe/lisbon' ->
 * 'Europe/Lisbon'). Throws RangeError for unknown names and for UTC offsets like '+03:00', which
 * Intl accepts but which have no daylight-saving rules.
 */
export function resolveTimezone(name: string) {
  const resolved = new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone
  if (resolved.startsWith('+') || resolved.startsWith('-')) {
    throw new RangeError(`Not an IANA timezone: ${name}`)
  }
  return resolved
}

/** The calendar day ('YYYY-MM-DD') that `instant` falls on in `timezone`. */
export function localDay(instant: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: resolveTimezone(timezone),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant)
  const part = (type: 'year' | 'month' | 'day') => parts.find((p) => p.type === type)?.value
  return `${part('year')}-${part('month')}-${part('day')}`
}

/** The month ('YYYY-MM') of a 'YYYY-MM-DD' day. */
export function monthOf(day: string) {
  return day.slice(0, 7)
}

/** How many days the month of a 'YYYY-MM-DD' day has. */
export function daysInMonth(day: string) {
  // Day 0 of the next month is the last day of this one; months here are 1-based, Date.UTC's 0-based.
  return new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).getUTCDate()
}

/** First and last day ('YYYY-MM-DD') of a 'YYYY-MM' month. */
export function monthBounds(month: string) {
  return {
    monthStart: `${month}-01`,
    monthEnd: `${month}-${String(daysInMonth(`${month}-01`)).padStart(2, '0')}`,
  }
}
