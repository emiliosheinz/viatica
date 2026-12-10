import { describe, expect, it } from 'vitest'
import { parseCurrency, parseCurrencyReply, parseSimple } from './parse-simple.ts'

describe('currency symbols and names', () => {
  it.each([
    ['USD', ['US$', 'U$', 'u$s', 'USD', 'usd', 'dólar', 'dólares']],
    ['GBP', ['£', 'libra', 'Libras', 'GBP', 'gbp', 'pounds']],
  ])('reads every alias of %s', (code, aliases) => {
    for (const alias of aliases) expect(parseCurrency(alias)).toBe(code)
  })

  it('keeps a bare $ ambiguous', () => {
    expect(parseCurrency('$')).toBeUndefined()
    expect(parseCurrencyReply('$')).toBeUndefined()
  })

  it('reads them in a currency reply', () => {
    expect(parseCurrencyReply('libras')).toBe('GBP')
    expect(parseCurrencyReply('em US$')).toBe('USD')
  })

  it('reads them in the simple parser', () => {
    expect(parseSimple('almoço 6 libras')?.currency).toBe('GBP')
    expect(parseSimple('12 usd lunch')?.currency).toBe('USD')
  })
})
