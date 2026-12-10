import { describe, expect, it } from 'vitest'
import { latestExpensesReply } from '../expenses/replies.ts'
import { budgetNotes } from './alerts.ts'
import { type Allocatable, allocate } from './allocation.ts'

const oneWay: Allocatable = {
  baseAmount: '1200.00',
  usageStart: '2027-01-15',
  usageEnd: '2027-04-15',
}

describe('a flight spread over its stay', () => {
  it('counts a round trip evenly from the outbound day up to the day before the return', () => {
    const roundTrip = { baseAmount: '4000.00', usageStart: '2027-01-10', usageEnd: '2027-01-30' }

    expect(allocate(roundTrip, '2027-01-10', '2027-01-10')).toBe(20000)
    expect(allocate(roundTrip, '2027-01-29', '2027-01-29')).toBe(20000)
    expect(allocate(roundTrip, '2027-01-30', '2027-01-30')).toBe(0)
  })

  it('puts the leftover cents of a one-way stay on its first days', () => {
    expect(allocate(oneWay, '2027-01-15', '2027-01-15')).toBe(1334)
    expect(allocate(oneWay, '2027-02-13', '2027-02-13')).toBe(1334)
    expect(allocate(oneWay, '2027-02-14', '2027-02-14')).toBe(1333)
    expect(allocate(oneWay, '2027-04-14', '2027-04-14')).toBe(1333)
    expect(allocate(oneWay, '2027-04-15', '2027-04-15')).toBe(0)
  })

  it('gives each month the share of its stay days', () => {
    expect(allocate(oneWay, '2027-01-01', '2027-01-31')).toBe(22678)
    expect(allocate(oneWay, '2027-02-01', '2027-02-28')).toBe(37337)
    expect(allocate(oneWay, '2027-03-01', '2027-03-31')).toBe(41323)
    expect(allocate(oneWay, '2027-04-01', '2027-04-30')).toBe(18662)
  })

  it('confirms the committed amount of every future month the stay reaches', async () => {
    const notes = await budgetNotes(
      {
        getTimezone: async () => 'America/Sao_Paulo',
        getBudgetForMonth: async (month) =>
          month >= '2027-01-01' ? { monthlyAmount: '14000.00' } : null,
        findMonthExpenses: async () => [oneWay],
        claimBudgetAlert: async () => true,
      },
      [oneWay],
      new Date('2026-12-10T15:00:00Z'),
    )

    expect(notes).toEqual([
      'Lançado para janeiro de 2027: R$ 226,78 comprometidos de R$ 14.000,00.',
      'Lançado para fevereiro de 2027: R$ 373,37 comprometidos de R$ 14.000,00.',
      'Lançado para março de 2027: R$ 413,23 comprometidos de R$ 14.000,00.',
      'Lançado para abril de 2027: R$ 186,62 comprometidos de R$ 14.000,00.',
    ])
  })

  it('lists the flight with its stay, as a lodging stay', () => {
    const reply = latestExpensesReply([
      {
        originalAmount: '1200.00',
        originalCurrency: 'BRL',
        description: 'passagem JP',
        usageStart: '2027-01-15',
        usageEnd: '2027-04-15',
      },
    ])

    expect(reply.split('\n')[1]).toMatch(/^15\/01 a 15\/04 · passagem JP · /)
  })
})
