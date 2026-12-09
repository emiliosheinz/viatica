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
})
