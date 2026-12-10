import { describe, expect, it } from 'vitest'
import {
  impossibleDate,
  parseCurrency,
  parseCurrencyReply,
  parseSimple,
  statedDayMonths,
} from './parse-simple.ts'

describe('parseSimple', () => {
  it.each([
    ['25 eur lunch', { amount: 25, currency: 'EUR', category: 'food', description: 'lunch' }],
    [
      'almoço 32,50 reais',
      { amount: 32.5, currency: 'BRL', category: 'food', description: 'almoço' },
    ],
    [
      '12.5 usd uber',
      { amount: 12.5, currency: 'USD', category: 'transport', description: 'uber' },
    ],
    [
      '  Uber aeroporto   40 R$ ',
      { amount: 40, currency: 'BRL', category: 'transport', description: 'Uber aeroporto' },
    ],
    [
      'almoco no restaurante 80 reais',
      { amount: 80, currency: 'BRL', category: 'food', description: 'almoco no restaurante' },
    ],
    ['200 € hotel', { amount: 200, currency: 'EUR', category: 'lodging', description: 'hotel' }],
    ['Museu 15 Euros', { amount: 15, currency: 'EUR', category: 'leisure', description: 'Museu' }],
    [
      '30 dólares presente',
      { amount: 30, currency: 'USD', category: 'shopping', description: 'presente' },
    ],
  ])('reads %j', (text, expected) => {
    expect(parseSimple(text)).toEqual(expected)
  })

  it.each([
    ['free text', 'spent 15 reais on lunch'],
    ['several amounts', 'lunch 50 reais and uber 20 reais'],
    ['a missing currency', '25 lunch'],
    ['a zero amount', '0 eur lunch'],
    ['a negative amount', '-3 eur lunch'],
    ['an unknown keyword', '25 eur souvenirs'],
    ['conflicting keywords', '25 eur uber lunch'],
    ['no description', '25 eur'],
    ['a date word', 'almoço ontem 30 reais'],
    ['a written date', '25 eur lunch 3/12'],
    ['a thousands separator', '1.200 reais hotel'],
    ['three decimals', '12.345 eur lunch'],
    ['an unsupported currency', '25 chf lunch'],
    ['an empty message', ''],
    ['a second currency word', '25 eur lunch dollars'],
    ['a weekday', '25 eur lunch sexta'],
    ['an English weekday', '25 eur lunch friday'],
    ['a relative date', '25 eur lunch last week'],
    ['an unknown word beside a keyword', 'almoço com amigos 80 reais'],
    ['only connectors', '25 eur de'],
    ['a leading zero', '025 eur lunch'],
    ['ten integer digits', '1000000000 eur hotel'],
  ])('returns null for %s', (_, text) => {
    expect(parseSimple(text)).toBeNull()
  })
})

describe('parseCurrency', () => {
  it.each([
    ['BRL', ['brl', 'R$', 'real', 'Reais']],
    ['EUR', ['eur', '€', 'euro', 'EUROS']],
    ['USD', ['usd', 'US$', 'dólar', 'dólares', 'dolar', 'dollar', 'dollars']],
  ])('reads every alias of %s', (code, aliases) => {
    for (const alias of aliases) expect(parseCurrency(alias)).toBe(code)
  })

  it('returns undefined for a word that names no currency', () => {
    expect(parseCurrency('pesos')).toBeUndefined()
  })
})

describe('parseCurrencyReply', () => {
  it.each([
    ['euros', 'EUR'],
    ['Em reais!', 'BRL'],
    ['dólares', 'USD'],
    ['eur, euros', 'EUR'],
    ['ARS', 'ARS'],
    ['em COP', 'COP'],
    ['usd', 'USD'],
  ])('reads %s as %s', (text, currency) => {
    expect(parseCurrencyReply(text)).toBe(currency)
  })

  it.each(['pesos', 'ok', 'euros ou reais', 'café 5 euros', '', 'top', 'XYZ', 'ARS ou EUR'])(
    'names no single currency in %j',
    (text) => {
      expect(parseCurrencyReply(text)).toBeUndefined()
    },
  )
})

describe('statedDayMonths', () => {
  it('lists numeric dates in order, ignoring the year', () => {
    expect(statedDayMonths('de 28/12 a 05/01/2027')).toEqual([
      { day: 28, month: 12 },
      { day: 5, month: 1 },
    ])
  })

  it('finds none in named dates', () => {
    expect(statedDayMonths('de 20 a 25 de dezembro')).toEqual([])
  })
})

describe('impossibleDate', () => {
  it.each([
    ['gastei 30 reais em 31/02', '31/02'],
    ['gastei 30 reais em 31 de fevereiro', '31/02'],
    ['jantar 80 reais 31/04/2027', '31/04'],
    ['jantar 80 reais 29/02/2027', '29/02'],
  ])('finds the impossible date in %j', (text, expected) => {
    expect(impossibleDate(text)).toBe(expected)
  })

  it.each([
    'jantar 80 reais 29/02',
    'jantar 80 reais 30/04',
    'jantar 80 reais 29/02/2028',
    'gastei 30 reais em 30 de abril',
    'gastei 30 reais',
  ])('finds none in %j', (text) => {
    expect(impossibleDate(text)).toBeUndefined()
  })
})
