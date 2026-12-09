import { describe, expect, it } from 'vitest'
import { parseDatesReply } from './parse-simple.ts'

const today = '2026-12-09'
const period = (usageStart: string, usageEnd: string) => ({ usageStart, usageEnd })

describe('parseDatesReply', () => {
  it.each([
    '20/04 a 30/04',
    '20/04 to 30/04',
    '20/04 - 30/04',
    '20/04 até 30/04',
    '20/04 – 30/04',
    'de 20/04 ate 30/04!',
  ])('reads the period of %j', (text) => {
    expect(parseDatesReply(text, '2026-04-10')).toEqual(period('2026-04-20', '2026-04-30'))
  })

  it('reads a single date as a one-day period', () => {
    expect(parseDatesReply('20/04', '2026-04-10')).toEqual(period('2026-04-20', '2026-04-20'))
  })

  it('picks the start occurrence closest to today', () => {
    expect(parseDatesReply('20/04', today)).toEqual(period('2027-04-20', '2027-04-20'))
    expect(parseDatesReply('20/10', today)).toEqual(period('2026-10-20', '2026-10-20'))
    expect(parseDatesReply('20/04', '2026-01-05')).toEqual(period('2026-04-20', '2026-04-20'))
    expect(parseDatesReply('28/12', '2026-01-05')).toEqual(period('2025-12-28', '2025-12-28'))
  })

  it('moves a yearless end past the new year', () => {
    expect(parseDatesReply('28/12 a 05/01', today)).toEqual(period('2026-12-28', '2027-01-05'))
  })

  it('uses the years given', () => {
    expect(parseDatesReply('28/12/2026 - 05/01/2027', today)).toEqual(
      period('2026-12-28', '2027-01-05'),
    )
    expect(parseDatesReply('20/04/2025', today)).toEqual(period('2025-04-20', '2025-04-20'))
  })

  it.each([
    ['an end before the start with explicit years', '20/04/2026 a 10/04/2026'],
    ['a day that does not exist', '31/02 a 05/03'],
    ['a month that does not exist', '10/13'],
    ['three dates', '10/04 a 20/04 a 30/04'],
    ['two dates without a separator', '10/04 e 20/04'],
    ['a two-digit year', '20/4/26'],
    ['an amount', '25 euros'],
    ['a currency', 'euros'],
  ])('names no period for %s', (_case, text) => {
    expect(parseDatesReply(text, today)).toBeUndefined()
  })
})
