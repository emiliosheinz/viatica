import { describe, expect, it, vi } from 'vitest'
import { runDailyJob } from './daily.ts'

describe('runDailyJob', () => {
  it('rejects with the fetch error and saves nothing', async () => {
    const saveRates = vi.fn(async () => {})
    const failure = new Error('Frankfurter rates request failed (HTTP 503)')

    await expect(
      runDailyJob({ fetchRates: async () => Promise.reject(failure), saveRates }),
    ).rejects.toBe(failure)
    expect(saveRates).not.toHaveBeenCalled()
  })

  it('rejects and saves nothing when Frankfurter returns no rates', async () => {
    const saveRates = vi.fn(async () => {})

    await expect(runDailyJob({ fetchRates: async () => [], saveRates })).rejects.toThrow(
      'Frankfurter returned no rates',
    )
    expect(saveRates).not.toHaveBeenCalled()
  })

  it('rejects when saving fails', async () => {
    const failure = new Error('connection refused')
    const fetchRates = async () => [{ date: '2026-12-09', currency: 'USD', rateToBrl: 5 }]

    await expect(
      runDailyJob({ fetchRates, saveRates: async () => Promise.reject(failure) }),
    ).rejects.toBe(failure)
  })
})
