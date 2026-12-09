import { and, eq, gte, lte } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createDb } from '../../src/db/client.ts'
import { findRate, saveRates } from '../../src/db/exchange-rates.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { exchangeRates } from '../../src/db/schema.ts'
import { parseEnv } from '../../src/env.ts'
import { convertToBrl } from '../../src/fx/convert.ts'
import type { Rate } from '../../src/fx/frankfurter.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)
const { db } = database

// Days far in the past, so cleanup never touches rates a running bot saved.
const inTestRange = and(
  gte(exchangeRates.date, '1990-01-01'),
  lte(exchangeRates.date, '1990-12-31'),
)

beforeAll(async () => {
  await runMigrations(DATABASE_URL)
  await db.delete(exchangeRates).where(inTestRange)
})
afterEach(async () => {
  await db.delete(exchangeRates).where(inTestRange)
})
afterAll(() => database.close())

describe('migrations', () => {
  it('re-run cleanly once exchange_rates exists', async () => {
    await expect(runMigrations(DATABASE_URL)).resolves.toBeUndefined()
  })
})

describe('saveRates', () => {
  it('stores the rate with the default source and replaces it on a second save', async () => {
    await saveRates(db, [{ date: '1990-03-02', currency: 'EUR', rateToBrl: 6.25 }])
    await saveRates(db, [{ date: '1990-03-02', currency: 'EUR', rateToBrl: 6.5 }])

    const rows = await db.select().from(exchangeRates).where(inTestRange)
    expect(rows).toEqual([
      { date: '1990-03-02', currency: 'EUR', rateToBrl: '6.50000000', source: 'frankfurter' },
    ])
  })

  it('does nothing for no rows', async () => {
    await expect(saveRates(db, [])).resolves.toBeUndefined()
  })
})

describe('findRate', () => {
  it("uses Friday's rate for a Saturday", async () => {
    // 1990-03-02 is a Friday.
    await saveRates(db, [{ date: '1990-03-02', currency: 'EUR', rateToBrl: 6.25 }])

    await expect(findRate(db, 'EUR', '1990-03-03')).resolves.toEqual({
      date: '1990-03-02',
      currency: 'EUR',
      rateToBrl: 6.25,
    })
  })

  it('takes the newest rate in the window and ignores later days and other currencies', async () => {
    await saveRates(db, [
      { date: '1990-03-01', currency: 'EUR', rateToBrl: 6.1 },
      { date: '1990-03-03', currency: 'EUR', rateToBrl: 6.3 },
      { date: '1990-03-05', currency: 'EUR', rateToBrl: 6.5 },
      { date: '1990-03-04', currency: 'USD', rateToBrl: 5.5 },
    ])

    const rate = await findRate(db, 'EUR', '1990-03-04')
    expect(rate?.rateToBrl).toBe(6.3)
  })

  it('accepts a rate exactly 4 days old and nothing older', async () => {
    await saveRates(db, [{ date: '1990-03-01', currency: 'EUR', rateToBrl: 6.25 }])

    await expect(findRate(db, 'EUR', '1990-03-05')).resolves.toBeDefined()
    await expect(findRate(db, 'EUR', '1990-03-06')).resolves.toBeUndefined()
  })
})

describe('convertToBrl with saved rates', () => {
  function dbDeps() {
    const fetchRates = vi.fn(
      async (date: string): Promise<Rate[]> => [{ date, currency: 'EUR', rateToBrl: 6.25 }],
    )
    return {
      findRate: (currency: string, day: string) => findRate(db, currency, day),
      saveRates: (rows: Rate[]) => saveRates(db, rows),
      fetchRates,
    }
  }

  it("converts a Saturday expense with Friday's saved rate without fetching", async () => {
    await saveRates(db, [{ date: '1990-03-02', currency: 'EUR', rateToBrl: 6 }])
    const deps = dbDeps()

    const result = await convertToBrl(deps, 10, 'EUR', '1990-03-03')

    expect(result).toEqual({ status: 'converted', baseAmount: 60, rate: 6 })
    expect(deps.fetchRates).not.toHaveBeenCalled()
  })

  it('fetches when the newest saved rate is 5 days old', async () => {
    await saveRates(db, [{ date: '1990-03-01', currency: 'EUR', rateToBrl: 6 }])
    const deps = dbDeps()

    const result = await convertToBrl(deps, 10, 'EUR', '1990-03-06')

    expect(result).toEqual({ status: 'converted', baseAmount: 62.5, rate: 6.25 })
    expect(deps.fetchRates).toHaveBeenCalledWith('1990-03-06')
  })

  it('fetches a missing day once, saves it, and then converts from the database only', async () => {
    const deps = dbDeps()
    const { fetchRates } = deps

    const first = await convertToBrl(deps, 10, 'EUR', '1990-06-15')
    const second = await convertToBrl(deps, 20, 'EUR', '1990-06-15')

    expect(first).toEqual({ status: 'converted', baseAmount: 62.5, rate: 6.25 })
    expect(second).toEqual({ status: 'converted', baseAmount: 125, rate: 6.25 })
    expect(fetchRates).toHaveBeenCalledOnce()
    const saved = await db.select().from(exchangeRates).where(eq(exchangeRates.date, '1990-06-15'))
    expect(saved).toHaveLength(1)
  })
})
