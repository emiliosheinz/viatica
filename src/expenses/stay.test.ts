import { describe, expect, it } from 'vitest'
import { stayEnd } from './stay.ts'

describe('stayEnd', () => {
  it.each([
    ['2027-01-15', { count: 3, unit: 'month' }, '2027-04-15'],
    ['2027-01-15', { count: 2, unit: 'month' }, '2027-03-15'],
    ['2027-01-15', { count: 2, unit: 'week' }, '2027-01-29'],
    ['2027-01-15', { count: 40, unit: 'day' }, '2027-02-24'],
    ['2027-01-15', { count: 1, unit: 'year' }, '2028-01-15'],
    ['2026-11-20', { count: 3, unit: 'month' }, '2027-02-20'],
    ['2026-12-28', { count: 1, unit: 'week' }, '2027-01-04'],
  ] as const)('ends a stay from %s lasting %o on %s', (start, duration, end) => {
    expect(stayEnd(start, duration)).toBe(end)
  })

  it('lands on the last day of a shorter target month', () => {
    expect(stayEnd('2027-01-31', { count: 1, unit: 'month' })).toBe('2027-02-28')
    expect(stayEnd('2027-08-31', { count: 1, unit: 'month' })).toBe('2027-09-30')
  })

  it('keeps 29 February only in a leap year', () => {
    expect(stayEnd('2028-02-29', { count: 1, unit: 'year' })).toBe('2029-02-28')
    expect(stayEnd('2028-01-29', { count: 1, unit: 'month' })).toBe('2028-02-29')
  })
})
