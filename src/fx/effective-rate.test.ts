import { describe, expect, it } from 'vitest'
import { applyBrlCorrection } from './effective-rate.ts'

describe('applyBrlCorrection', () => {
  it('stores the reais charged and the rate they imply', () => {
    expect(applyBrlCorrection({ originalAmount: '25.00', originalCurrency: 'EUR' }, 132)).toEqual({
      baseAmount: '132.00',
      exchangeRate: '5.28000000',
      conversionStatus: 'converted',
    })
  })

  it('rejects a non-positive amount and a BRL expense', () => {
    const eur = { originalAmount: '25.00', originalCurrency: 'EUR' }

    expect(() => applyBrlCorrection(eur, 0)).toThrow(RangeError)
    expect(() => applyBrlCorrection(eur, -5)).toThrow(RangeError)
    expect(() =>
      applyBrlCorrection({ originalAmount: '25.00', originalCurrency: 'BRL' }, 132),
    ).toThrow()
  })
})
