import { describe, expect, it } from 'vitest'
import { buildConfirmation, currencyQuestion, HELP, type ReplyRow } from './replies.ts'

const eurLunch: ReplyRow = {
  originalAmount: '25.00',
  originalCurrency: 'EUR',
  baseAmount: '156.25',
  conversionStatus: 'converted',
  category: 'food',
  description: 'lunch',
}
const brlUber: ReplyRow = {
  originalAmount: '50.00',
  originalCurrency: 'BRL',
  baseAmount: '50.00',
  conversionStatus: 'converted',
  category: 'transport',
  description: 'uber',
}

describe('buildConfirmation', () => {
  it('shows a converted foreign-currency item with its BRL value', () => {
    expect(buildConfirmation([eurLunch])).toBe(
      'Registrado: 25,00 EUR · alimentação · lunch · R$ 156,25',
    )
  })

  it('shows a pending conversion as conversão pendente', () => {
    expect(
      buildConfirmation([{ ...eurLunch, baseAmount: null, conversionStatus: 'pending' }]),
    ).toBe('Registrado: 25,00 EUR · alimentação · lunch · conversão pendente')
  })

  it('shows a BRL item with the amount once and no conversion part', () => {
    expect(buildConfirmation([brlUber])).toBe('Registrado: R$ 50,00 · transporte · uber')
  })

  it('writes one line per row and no balance line', () => {
    expect(buildConfirmation([eurLunch, brlUber])).toBe(
      'Registrado: 25,00 EUR · alimentação · lunch · R$ 156,25\nRegistrado: R$ 50,00 · transporte · uber',
    )
  })

  it('uses comma decimals and the dot thousands separator', () => {
    expect(
      buildConfirmation([{ ...eurLunch, originalAmount: '1234.5', baseAmount: '7890123.40' }]),
    ).toBe('Registrado: 1.234,50 EUR · alimentação · lunch · R$ 7.890.123,40')
  })
})

describe('currencyQuestion', () => {
  it('names the single item without a currency', () => {
    expect(currencyQuestion([{ description: 'uber', amount: 20 }])).toBe(
      'Qual moeda de uber (20)? Reais, euros, dólares…',
    )
  })

  it('lists several items with compact amounts', () => {
    expect(
      currencyQuestion([
        { description: 'uber', amount: 20 },
        { description: 'táxi', amount: 3.5 },
      ]),
    ).toBe('Qual moeda de uber (20) e táxi (3,5)? Reais, euros, dólares…')
  })

  it('groups thousands', () => {
    expect(currencyQuestion([{ description: 'hotel', amount: 5000 }])).toBe(
      'Qual moeda de hotel (5.000)? Reais, euros, dólares…',
    )
  })
})
