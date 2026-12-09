import { afterEach, describe, expect, it, vi } from 'vitest'
import { convertToBrl, rateDay } from './convert.ts'
import type { Rate } from './frankfurter.ts'

function fakeDeps({ saved = [] as Rate[], fetched = [] as Rate[] | Error } = {}) {
  const calls = { findRate: 0, saveRates: [] as Rate[][], fetchRates: [] as string[] }
  return {
    calls,
    deps: {
      findRate: async (currency: string, day: string) => {
        calls.findRate++
        return saved.find((row) => row.currency === currency && row.date === day)
      },
      saveRates: async (rows: Rate[]) => {
        calls.saveRates.push(rows)
      },
      fetchRates: async (date: string) => {
        calls.fetchRates.push(date)
        if (fetched instanceof Error) throw fetched
        return fetched
      },
    },
  }
}

afterEach(() => vi.restoreAllMocks())

describe('convertToBrl', () => {
  it('converts BRL at rate 1 without looking anything up', async () => {
    const { deps, calls } = fakeDeps()

    await expect(convertToBrl(deps, 42.5, 'BRL', '2026-12-04')).resolves.toEqual({
      status: 'converted',
      baseAmount: 42.5,
      rate: 1,
    })
    expect(calls).toEqual({ findRate: 0, saveRates: [], fetchRates: [] })
  })

  it('uses a saved rate and rounds the BRL amount to cents, without fetching', async () => {
    const { deps, calls } = fakeDeps({
      saved: [{ date: '2026-12-04', currency: 'EUR', rateToBrl: 6.123456 }],
    })

    await expect(convertToBrl(deps, 10, 'EUR', '2026-12-04')).resolves.toEqual({
      status: 'converted',
      baseAmount: 61.23,
      rate: 6.123456,
    })
    expect(calls.fetchRates).toEqual([])
  })

  it('fetches the historical day when no rate is saved, saves every row and converts', async () => {
    const fetched = [
      { date: '2026-12-04', currency: 'EUR', rateToBrl: 6.25 },
      { date: '2026-12-04', currency: 'ARS', rateToBrl: 0.004 },
    ]
    const { deps, calls } = fakeDeps({ fetched })

    await expect(convertToBrl(deps, 5000, 'ARS', '2026-12-04')).resolves.toEqual({
      status: 'converted',
      baseAmount: 20,
      rate: 0.004,
    })
    expect(calls.fetchRates).toEqual(['2026-12-04'])
    expect(calls.saveRates).toEqual([fetched])
  })

  it('returns pending and logs when the fetch fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { deps } = fakeDeps({ fetched: new Error('timeout') })

    await expect(convertToBrl(deps, 10, 'EUR', '2026-12-04')).resolves.toEqual({
      status: 'pending',
    })
    expect(log).toHaveBeenCalledOnce()
  })

  it('returns pending and logs when the database lookup fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { deps } = fakeDeps()
    deps.findRate = async () => {
      throw new Error('connection refused')
    }

    await expect(convertToBrl(deps, 10, 'EUR', '2026-12-04')).resolves.toEqual({
      status: 'pending',
    })
    expect(log).toHaveBeenCalledOnce()
  })

  it('returns pending and logs when the fetched day has no rate for the currency', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { deps } = fakeDeps({ fetched: [] })

    await expect(convertToBrl(deps, 10, 'EUR', '2099-01-01')).resolves.toEqual({
      status: 'pending',
    })
    expect(log).toHaveBeenCalledOnce()
  })
})

describe('rateDay', () => {
  it('is the UTC date of the purchase, not the local one', () => {
    // 23:30 in São Paulo on Dec 4 is already Dec 5 in UTC.
    expect(rateDay(new Date('2026-12-04T23:30:00-03:00'))).toBe('2026-12-05')
  })
})
