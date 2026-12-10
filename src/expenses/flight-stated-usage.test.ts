import { describe, expect, it } from 'vitest'
import { type ExpenseItem, flightNeeds, hasUnclearPeriod, statedUsage } from './add-expenses.ts'

const flight = (fields: Partial<ExpenseItem>): ExpenseItem => ({
  amount: 1200,
  currency: 'BRL',
  category: 'transport',
  description: 'passagem JP',
  date: null,
  flight: true,
  ...fields,
})

describe('statedUsage of a flight', () => {
  it('spans a round trip from the outbound day to the return day', () => {
    expect(statedUsage(flight({ usageStart: '2027-01-10', usageEnd: '2027-01-30' }))).toEqual({
      usageStart: '2027-01-10',
      usageEnd: '2027-01-30',
    })
  })

  it('ends a one-way stay after its stated length', () => {
    const item = flight({ usageStart: '2027-01-15', duration: { count: 3, unit: 'month' } })
    expect(statedUsage(item)).toEqual({ usageStart: '2027-01-15', usageEnd: '2027-04-15' })
  })

  it('takes the stated end over a stated length', () => {
    const item = flight({
      usageStart: '2027-01-15',
      usageEnd: '2027-04-10',
      duration: { count: 3, unit: 'month' },
    })
    expect(statedUsage(item)?.usageEnd).toBe('2027-04-10')
  })

  it.each([
    ['no stay', {}],
    ['an end on the outbound day', { usageEnd: '2027-01-15' }],
    ['an end before the outbound day', { usageEnd: '2026-01-10' }],
  ])('has no usage with %s', (_name, fields) => {
    expect(statedUsage(flight({ usageStart: '2027-01-15', ...fields }))).toBeNull()
  })

  it('keeps a single day for other transport', () => {
    const bus = flight({ flight: false, usageStart: '2027-01-20' })
    expect(statedUsage(bus)).toEqual({ usageStart: '2027-01-20', usageEnd: '2027-01-20' })
  })
})

describe('flightNeeds', () => {
  it('asks for the day and the stay of a flight with no outbound day', () => {
    expect(flightNeeds(flight({}))).toBe('flight')
  })

  it('asks for the stay of a flight with only its outbound day', () => {
    expect(flightNeeds(flight({ usageStart: '2027-01-15' }))).toBe('stay')
  })

  it('needs nothing for a flight with a stay or for other items', () => {
    expect(flightNeeds(flight({ usageStart: '2027-01-15', usageEnd: '2027-04-10' }))).toBe(
      undefined,
    )
    expect(flightNeeds(flight({ flight: false }))).toBe(undefined)
  })

  it('never sends a flight to the dates question', () => {
    expect(hasUnclearPeriod(flight({ usageStart: '2027-01-15', periodVague: true }))).toBe(false)
  })
})
