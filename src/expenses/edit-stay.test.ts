import { describe, expect, it } from 'vitest'
import type { StoredExpense } from '../db/expenses.ts'
import { changesFromItem, editedFields } from './edit.ts'

const tz = 'America/Sao_Paulo'

function flight(overrides: Partial<StoredExpense> = {}): StoredExpense {
  return {
    id: 7,
    userId: 1,
    originalAmount: '1200.00',
    originalCurrency: 'BRL',
    baseAmount: '1200.00',
    exchangeRate: '1',
    conversionStatus: 'converted',
    category: 'transport',
    description: 'passagem JP',
    purchasedAt: new Date('2026-12-10T15:00:00Z'),
    usageStart: '2027-01-15',
    usageEnd: '2027-04-15',
    telegramUserMessageId: 41,
    telegramBotMessageId: 500,
    itemIndex: 0,
    deletedAt: null,
    createdAt: new Date('2026-12-10T15:00:00Z'),
    updatedAt: new Date('2026-12-10T15:00:00Z'),
    ...overrides,
  }
}

const usageOf = (fields: ReturnType<typeof editedFields>) => [fields.usageStart, fields.usageEnd]

describe('correcting the stay of a flight', () => {
  it('moves the end to the day they now leave, keeping the amount', () => {
    const fields = editedFields(flight(), { usageEnd: '2027-02-22' }, tz)

    expect(usageOf(fields)).toEqual(['2027-01-15', '2027-02-22'])
    expect(fields.originalAmount).toBe('1200.00')
  })

  it('counts a new length of the stay from its start', () => {
    const fields = editedFields(flight(), { duration: { count: 2, unit: 'month' } }, tz)

    expect(usageOf(fields)).toEqual(['2027-01-15', '2027-03-15'])
  })

  it('moves the outbound day and keeps the day they leave', () => {
    expect(usageOf(editedFields(flight(), { usageStart: '2027-01-20' }, tz))).toEqual([
      '2027-01-20',
      '2027-04-15',
    ])
  })

  it.each([
    ['ends on its start', { usageEnd: '2027-01-15' }],
    ['ends before its start', { usageEnd: '2027-01-10' }],
    ['starts after its end', { usageStart: '2027-05-20' }],
    ['starts on its end', { usageStart: '2027-04-15' }],
  ])('keeps the stored stay when the change %s', (_name, changes) => {
    expect(usageOf(editedFields(flight(), changes, tz))).toEqual(['2027-01-15', '2027-04-15'])
  })

  it('keeps the stored end in its year when a new start passes it near New Year', () => {
    const winter = flight({ usageStart: '2026-12-20', usageEnd: '2027-01-10' })

    expect(usageOf(editedFields(winter, { usageStart: '2027-12-28' }, tz))).toEqual([
      '2026-12-20',
      '2027-01-10',
    ])
  })

  it('still moves a stay to the one day a correction names with its start', () => {
    const lodging = flight({
      category: 'lodging',
      usageStart: '2027-04-20',
      usageEnd: '2027-04-25',
    })

    expect(
      usageOf(editedFields(lodging, { usageStart: '2027-04-20', usageEnd: '2027-04-20' }, tz)),
    ).toEqual(['2027-04-20', '2027-04-20'])
  })

  it('gives a flight stored on its outbound day the stay a correction states', () => {
    const legacy = flight({ usageEnd: '2027-01-15' })

    expect(usageOf(editedFields(legacy, { duration: { count: 3, unit: 'month' } }, tz))).toEqual([
      '2027-01-15',
      '2027-04-15',
    ])
  })
})

describe('re-reading an edited flight message', () => {
  const item = {
    amount: 1200,
    currency: 'BRL',
    category: 'transport' as const,
    description: 'passagem JP',
    date: null,
    flight: true,
  }

  it('takes the stay the edited text states', () => {
    const changes = changesFromItem(
      flight(),
      { ...item, usageStart: '2027-01-15', duration: { count: 2, unit: 'month' } },
      tz,
    )

    expect(usageOf(editedFields(flight(), changes, tz))).toEqual(['2027-01-15', '2027-03-15'])
  })

  it('moves only the outbound day when the edited text states no stay', () => {
    const changes = changesFromItem(flight(), { ...item, usageStart: '2027-01-20' }, tz)

    expect(usageOf(editedFields(flight(), changes, tz))).toEqual(['2027-01-20', '2027-04-15'])
  })

  it('keeps the stored stay when the new outbound day is on or after its end', () => {
    const changes = changesFromItem(flight(), { ...item, usageStart: '2027-05-20' }, tz)

    expect(usageOf(editedFields(flight(), changes, tz))).toEqual(['2027-01-15', '2027-04-15'])
  })
})
