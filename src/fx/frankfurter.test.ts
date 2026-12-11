import { describe, expect, it } from 'vitest'
import { fetchRates } from './frankfurter.ts'

function fakeFrankfurter(status: number, body: string) {
  const urls: string[] = []
  const signals: (AbortSignal | null | undefined)[] = []
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    urls.push(String(url))
    signals.push(init?.signal)
    return new Response(body, { status })
  }
  return { fetch: fetch as typeof globalThis.fetch, urls, signals }
}

describe('fetchRates', () => {
  it('inverts BRL -> currency quotes into BRL per unit of the currency', async () => {
    const body = JSON.stringify([
      { date: '2026-12-04', base: 'BRL', quote: 'EUR', rate: 0.16 },
      { date: '2026-12-04', base: 'BRL', quote: 'ARS', rate: 250 },
    ])
    const frankfurter = fakeFrankfurter(200, body)

    const rates = await fetchRates('2026-12-04', frankfurter.fetch)

    expect(rates).toEqual([
      { date: '2026-12-04', currency: 'EUR', rateToBrl: 6.25 },
      { date: '2026-12-04', currency: 'ARS', rateToBrl: 0.004 },
    ])
    expect(frankfurter.urls).toEqual([
      'https://api.frankfurter.dev/v2/rates?base=BRL&date=2026-12-04',
    ])
    expect(frankfurter.signals[0]).toBeInstanceOf(AbortSignal)
  })

  it('asks for the latest rates without a date', async () => {
    const frankfurter = fakeFrankfurter(200, '[]')

    await expect(fetchRates('latest', frankfurter.fetch)).resolves.toEqual([])
    expect(frankfurter.urls).toEqual(['https://api.frankfurter.dev/v2/rates?base=BRL'])
  })

  it('skips quotes that are not three-letter currency codes', async () => {
    const body = JSON.stringify([
      { date: '2026-12-04', base: 'BRL', quote: 'USDT', rate: 0.17 },
      { date: '2026-12-04', base: 'BRL', quote: 'EUR', rate: 0.16 },
    ])

    const rates = await fetchRates('2026-12-04', fakeFrankfurter(200, body).fetch)

    expect(rates.map((rate) => rate.currency)).toEqual(['EUR'])
  })

  it('rounds rates to 8 decimals and drops one too small to store', async () => {
    const body = JSON.stringify([
      { date: '2026-12-04', base: 'BRL', quote: 'XYZ', rate: 3 },
      { date: '2026-12-04', base: 'BRL', quote: 'ABC', rate: 1e9 },
    ])

    const rates = await fetchRates('2026-12-04', fakeFrankfurter(200, body).fetch)

    expect(rates).toEqual([{ date: '2026-12-04', currency: 'XYZ', rateToBrl: 0.33333333 }])
  })

  it.each([
    ['not JSON', 'oops'],
    ['an object instead of an array', JSON.stringify({ rates: { EUR: 0.16 } })],
    ['a zero rate', JSON.stringify([{ date: '2026-12-04', base: 'BRL', quote: 'EUR', rate: 0 }])],
    ['another base', JSON.stringify([{ date: '2026-12-04', base: 'EUR', quote: 'BRL', rate: 6 }])],
  ])('rejects %s', async (_, body) => {
    await expect(fetchRates('latest', fakeFrankfurter(200, body).fetch)).rejects.toThrow()
  })

  describe('with a timeout', () => {
    const body = JSON.stringify([{ date: '2026-12-11', base: 'BRL', quote: 'EUR', rate: 0.16 }])

    // Answers after delayMs unless the request is aborted first, like a slow Frankfurter.
    function slowFrankfurter(delayMs: number) {
      return ((_url: string | URL | Request, init?: RequestInit) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => resolve(new Response(body)), delayMs)
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(init.signal?.reason)
          })
        })) as typeof globalThis.fetch
    }

    it('waits for a response that arrives within it', async () => {
      await expect(fetchRates('latest', slowFrankfurter(50), 500)).resolves.toEqual([
        { date: '2026-12-11', currency: 'EUR', rateToBrl: 6.25 },
      ])
    })

    it('rejects with a TimeoutError when the response is slower than it', async () => {
      await expect(fetchRates('latest', slowFrankfurter(500), 20)).rejects.toMatchObject({
        name: 'TimeoutError',
      })
    })
  })

  it('rejects a non-2xx response naming the status', async () => {
    await expect(fetchRates('latest', fakeFrankfurter(503, '[]').fetch)).rejects.toThrow('HTTP 503')
  })
})
