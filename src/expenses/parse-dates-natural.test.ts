import { describe, expect, it } from 'vitest'
import { parseDatesReply } from './parse-simple.ts'

const today = '2026-12-09'
const period = (usageStart: string, usageEnd: string) => ({ usageStart, usageEnd })

describe('parseDatesReply with spelled-out dates', () => {
  it.each([
    'de 1 a 28 de fevereiro',
    '1 a 28/02',
    'dia 1 a 28 de fev',
    'do dia 1 ao dia 28 de Fevereiro',
    '1 de fevereiro a 28 de fevereiro',
    '01/02 ao dia 28/02',
  ])('reads the period of %j', (text) => {
    expect(parseDatesReply(text, today)).toEqual(period('2027-02-01', '2027-02-28'))
  })

  it('reads a period across months and a stated year', () => {
    expect(parseDatesReply('28 de dezembro a 3 de janeiro', today)).toEqual(
      period('2026-12-28', '2027-01-03'),
    )
    expect(parseDatesReply('1 a 5 de março de 2028', today)).toEqual(
      period('2028-03-01', '2028-03-05'),
    )
  })

  it('reads a single spelled-out date as a one-day period', () => {
    expect(parseDatesReply('20 de abril', today)).toEqual(period('2027-04-20', '2027-04-20'))
  })

  it.each(['fevereiro', '1 a 28', '30 de fevereiro', '1 de abacaxi'])(
    'reads no period in %j',
    (text) => {
      expect(parseDatesReply(text, today)).toBeUndefined()
    },
  )
})

describe('parseDatesReply with a partial reply', () => {
  it.each(['1 de fevereiro a 28', '1 e 28/02', 'dias 1 e 28 de fevereiro'])(
    'reads no period in %j, which leaves a day without its month',
    (text) => {
      expect(parseDatesReply(text, today)).toBeUndefined()
    },
  )

  it('reads "até o dia" as a separator', () => {
    expect(parseDatesReply('1 até o dia 28/02', today)).toEqual(period('2027-02-01', '2027-02-28'))
  })

  it('dates the start in the year stated only on the end', () => {
    expect(parseDatesReply('1 de fevereiro a 28 de fevereiro de 2028', today)).toEqual(
      period('2028-02-01', '2028-02-28'),
    )
    expect(parseDatesReply('28/12 a 03/01/2028', today)).toEqual(period('2027-12-28', '2028-01-03'))
  })

  it('reads no period for a leap day missing from the end year', () => {
    expect(parseDatesReply('29/02 a 10/03/2029', today)).toBeUndefined()
  })
})
