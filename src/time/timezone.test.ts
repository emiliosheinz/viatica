import { describe, expect, it } from 'vitest'
import { daysInMonth, localDay, monthOf, resolveTimezone } from './timezone.ts'

describe('localDay', () => {
  it.each([
    ['2026-04-01T02:30:00Z', 'America/Sao_Paulo', '2026-03-31'],
    ['2026-04-01T02:30:00Z', 'Europe/Lisbon', '2026-04-01'],
    ['2026-04-01T02:59:59.999Z', 'America/Sao_Paulo', '2026-03-31'],
    ['2026-04-01T03:00:00Z', 'America/Sao_Paulo', '2026-04-01'],
    ['2026-01-01T02:30:00Z', 'America/Sao_Paulo', '2025-12-31'],
  ])('puts %s on its local day in %s', (instant, timezone, day) => {
    expect(localDay(new Date(instant), timezone)).toBe(day)
  })

  it.each([
    // Lisbon is UTC+1 until summer time ends at 2026-10-25T01:00Z, then UTC+0.
    ['2026-10-24T23:30:00Z', '2026-10-25'],
    ['2026-10-25T23:30:00Z', '2026-10-25'],
  ])('follows the end of summer time: %s is %s in Lisbon', (instant, day) => {
    expect(localDay(new Date(instant), 'Europe/Lisbon')).toBe(day)
  })

  it.each([
    ['an unknown timezone', new Date('2026-04-01T00:00:00Z'), 'Lisbon'],
    ['a UTC offset', new Date('2026-04-01T00:00:00Z'), '+03:00'],
    ['an invalid date', new Date(Number.NaN), 'America/Sao_Paulo'],
  ])('throws RangeError for %s', (_case, instant, timezone) => {
    expect(() => localDay(instant, timezone)).toThrow(RangeError)
  })
})

describe('resolveTimezone', () => {
  it.each([
    ['europe/lisbon', 'Europe/Lisbon'],
    ['utc', 'UTC'],
    ['America/Sao_Paulo', 'America/Sao_Paulo'],
  ])('resolves %s to %s', (name, resolved) => {
    expect(resolveTimezone(name)).toBe(resolved)
  })

  it.each(['Lisbon', '', '+03:00', '-05:00'])('rejects %j', (name) => {
    expect(() => resolveTimezone(name)).toThrow(RangeError)
  })
})

describe('monthOf', () => {
  it('returns the year and month of a day', () => {
    expect(monthOf('2026-03-31')).toBe('2026-03')
  })
})

describe('daysInMonth', () => {
  it.each([
    ['2024-02-10', 29],
    ['2026-02-10', 28],
    ['2000-02-01', 29],
    ['1900-02-01', 28],
    ['2026-04-15', 30],
    ['2026-12-31', 31],
  ])('counts the days in the month of %s as %i', (day, days) => {
    expect(daysInMonth(day)).toBe(days)
  })
})
