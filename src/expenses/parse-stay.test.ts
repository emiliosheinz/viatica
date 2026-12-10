import { describe, expect, it } from 'vitest'
import { parseSimple, parseStayReply } from './parse-simple.ts'

const TODAY = '2026-12-10'
const OUTBOUND = '2027-01-15'

describe('parseStayReply with the outbound day known', () => {
  it.each([
    ['3 meses', '2027-04-15'],
    ['uns 3 meses', '2027-04-15'],
    ['Uns três meses', '2027-04-15'],
    ['2 semanas', '2027-01-29'],
    ['uma semana', '2027-01-22'],
    ['40 dias', '2027-02-24'],
    ['quinze dias', '2027-01-30'],
    ['sete meses', '2027-08-15'],
    ['um ano', '2028-01-15'],
    ['até 10/04', '2027-04-10'],
    ['10/04', '2027-04-10'],
    ['ate 10 de abril', '2027-04-10'],
    ['10/01', '2028-01-10'],
  ])('reads "%s" as a stay until %s', (reply, usageEnd) => {
    expect(parseStayReply(reply, OUTBOUND, TODAY)).toEqual({ usageStart: OUTBOUND, usageEnd })
  })

  it.each([
    'não sei',
    'talvez',
    'depois vejo',
    '0 dias',
    '15/01',
    'até 10/01/2027',
    '3 a 4 meses',
    '10/04, 3 meses',
  ])('reads no stay in "%s"', (reply) => {
    expect(parseStayReply(reply, OUTBOUND, TODAY)).toBeUndefined()
  })
})

describe('parseStayReply with the outbound day unknown', () => {
  it.each(['15/01, 3 meses', '15/01 até 15/04', '15/01 a 15/04', 'dia 15/01, ficamos 3 meses'])(
    'reads the day and the stay from "%s"',
    (reply) => {
      expect(parseStayReply(reply, null, TODAY)).toEqual({
        usageStart: '2027-01-15',
        usageEnd: '2027-04-15',
      })
    },
  )

  it.each(['15/01', '3 meses', 'não sei', '15/01 a 15/01'])(
    'needs both the day and the stay, so "%s" reads as none',
    (reply) => {
      expect(parseStayReply(reply, null, TODAY)).toBeUndefined()
    },
  )
})

describe('parseSimple and flights', () => {
  it.each(['voo 1200 reais', '1200 reais flight'])(
    'leaves "%s" to the classifier, which can tell it is a flight',
    (text) => {
      expect(parseSimple(text)).toBeNull()
    },
  )
})
