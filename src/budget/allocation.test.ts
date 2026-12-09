import { describe, expect, it } from 'vitest'
import { allocate } from './allocation.ts'

const stay = { baseAmount: '3000.00', usageStart: '2026-04-20', usageEnd: '2026-05-20' }

describe('allocate', () => {
  it.each([
    ['April', '2026-04-01', '2026-04-30', 110_000],
    ['May', '2026-05-01', '2026-05-31', 190_000],
    ['the check-out day alone', '2026-05-20', '2026-05-20', 0],
    ['every night of the stay', '2026-04-20', '2026-05-19', 300_000],
    ['a range that starts mid-stay and ends after it', '2026-05-15', '2026-06-10', 50_000],
    ['a range before the stay', '2026-04-01', '2026-04-19', 0],
    ['a range whose start is after its end', '2026-05-01', '2026-04-01', 0],
  ])('spreads a 30-night stay per night: %s', (_, from, to, cents) => {
    expect(allocate(stay, from, to)).toBe(cents)
  })

  it.each([
    ['100.00', [3334, 3333, 3333]],
    ['100.01', [3334, 3334, 3333]],
  ])('gives leftover cents of %s to the first nights', (baseAmount, perNight) => {
    const expense = { baseAmount, usageStart: '2026-04-01', usageEnd: '2026-04-04' }
    const nights = ['2026-04-01', '2026-04-02', '2026-04-03'].map((day) =>
      allocate(expense, day, day),
    )
    expect(nights).toEqual(perNight)
  })

  it('splits a stay across the new year by nights', () => {
    const expense = { baseAmount: '40.00', usageStart: '2026-12-30', usageEnd: '2027-01-03' }
    expect(allocate(expense, '2026-12-01', '2026-12-31')).toBe(2000)
    expect(allocate(expense, '2027-01-01', '2027-01-31')).toBe(2000)
  })

  it.each([
    ['the day itself', '2026-04-10', '2026-04-10', 4590],
    ['its month', '2026-04-01', '2026-04-30', 4590],
    ['the day before', '2026-04-09', '2026-04-09', 0],
    ['the day after', '2026-04-11', '2026-04-11', 0],
    ['the next month', '2026-05-01', '2026-05-31', 0],
  ])('counts a single-day expense fully on its day: %s', (_, from, to, cents) => {
    const expense = { baseAmount: '45.90', usageStart: '2026-04-10', usageEnd: '2026-04-10' }
    expect(allocate(expense, from, to)).toBe(cents)
  })

  it('counts a pending expense as 0', () => {
    expect(allocate({ ...stay, baseAmount: null }, '2026-04-01', '2026-05-31')).toBe(0)
  })

  it.each([
    ['usage that ends before it starts', { ...stay, usageEnd: '2026-04-19' }, '2026-04-01'],
    ['a day that does not exist', { ...stay, usageStart: '2026-13-40' }, '2026-04-01'],
    ['a range day in another format', stay, '2026-4-1'],
    ['an amount with three decimals', { ...stay, baseAmount: '12.345' }, '2026-04-01'],
  ])('rejects %s', (_, expense, from) => {
    expect(() => allocate(expense, from, '2026-04-30')).toThrow(RangeError)
  })
})
