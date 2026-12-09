import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { and, eq, gte, lte } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import { saveRates } from '../../src/db/exchange-rates.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { exchangeRates } from '../../src/db/schema.ts'
import { parseEnv } from '../../src/env.ts'
import { runDailyJob } from '../../src/jobs/daily.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database
const run = promisify(execFile)

// Days far in the past, so cleanup never touches rates a running bot saved.
const inTestRange = and(
  gte(exchangeRates.date, '1990-03-01'),
  lte(exchangeRates.date, '1990-03-31'),
)

beforeAll(() => runMigrations(DATABASE_URL))
afterEach(() => db.delete(exchangeRates).where(inTestRange))
afterAll(() => database.close())

const ratesOn = (date: string) =>
  db
    .select({ currency: exchangeRates.currency, rateToBrl: exchangeRates.rateToBrl })
    .from(exchangeRates)
    .where(eq(exchangeRates.date, date))
    .orderBy(exchangeRates.currency)

describe('runDailyJob', () => {
  it('saves the latest rates under the date Frankfurter returns', async () => {
    const fetchRates = vi.fn(async () => [
      { date: '1990-03-01', currency: 'EUR', rateToBrl: 6.25 },
      { date: '1990-03-01', currency: 'USD', rateToBrl: 5 },
    ])

    await runDailyJob({ fetchRates, saveRates: (rows) => saveRates(db, rows) })

    expect(fetchRates).toHaveBeenCalledWith('latest')
    expect(await ratesOn('1990-03-01')).toEqual([
      { currency: 'EUR', rateToBrl: '6.25000000' },
      { currency: 'USD', rateToBrl: '5.00000000' },
    ])
  })

  it('keeps one row per currency when it runs twice for the same date', async () => {
    const deps = (rateToBrl: number) => ({
      fetchRates: async () => [{ date: '1990-03-01', currency: 'USD', rateToBrl }],
      saveRates: (rows: Parameters<typeof saveRates>[1]) => saveRates(db, rows),
    })

    await runDailyJob(deps(5))
    await runDailyJob(deps(5.5))

    expect(await ratesOn('1990-03-01')).toEqual([{ currency: 'USD', rateToBrl: '5.50000000' }])
  })
})

describe('daily job script', () => {
  const script = new URL('../../src/jobs/daily.ts', import.meta.url).pathname
  // Replaces fetch in the child process, so the script runs without reaching Frankfurter.
  const stubFetch = (body: string) =>
    `data:text/javascript,${encodeURIComponent(`globalThis.fetch = async () => ${body}`)}`
  const runScript = (fetchBody: string, env: Record<string, string> = { DATABASE_URL }) =>
    run(process.execPath, ['--import', stubFetch(fetchBody), script], {
      env: { PATH: process.env.PATH ?? '', ...env },
      timeout: 10_000,
    }).then(
      ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
      (error: { code: number; stdout: string; stderr: string }) => error,
    )

  it('saves the rates, closes the database and exits 0', async () => {
    const body = JSON.stringify([{ date: '1990-03-02', base: 'BRL', quote: 'USD', rate: 0.2 }])

    const result = await runScript(`new Response(${JSON.stringify(body)})`)

    expect(result.code).toBe(0)
    expect(await ratesOn('1990-03-02')).toEqual([{ currency: 'USD', rateToBrl: '5.00000000' }])
  })

  it('logs and exits 1 when Frankfurter fails', async () => {
    const result = await runScript(`new Response('down', { status: 503 })`)

    expect(result.code).toBe(1)
    expect(result.stderr).toContain('daily job failed')
  })

  it('exits 1 naming DATABASE_URL when it is missing', async () => {
    const result = await runScript('new Response("[]")', {})

    expect(result.code).toBe(1)
    expect(result.stderr).toContain('DATABASE_URL')
  })
})
