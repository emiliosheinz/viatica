import { createDb } from '../db/client.ts'
import { findRate, saveRates } from '../db/exchange-rates.ts'
import { findPendingExpenses, markConverted } from '../db/pending-expenses.ts'
import { parseDatabaseEnv } from '../env.ts'
import { type Conversion, convertToBrl, rateDay } from '../fx/convert.ts'
import { fetchRates, type Rate } from '../fx/frankfurter.ts'

type Deps = {
  fetchRates: (date: 'latest') => Promise<Rate[]>
  saveRates: (rows: Rate[]) => Promise<void>
}

/**
 * Saves Frankfurter's latest BRL rates, so logging an expense rarely has to fetch them. Rejects when
 * Frankfurter returns no usable rate, so a silent empty run fails the cron instead of passing.
 */
export async function runDailyJob(deps: Deps) {
  const rates = await deps.fetchRates('latest')
  if (rates.length === 0) throw new Error('Frankfurter returned no rates')
  await deps.saveRates(rates)
}

type PendingExpense = {
  id: number
  originalAmount: string
  originalCurrency: string
  purchasedAt: Date
}

type PendingDeps = {
  findPending: () => Promise<PendingExpense[]>
  convert: (amount: number, currency: string, day: string) => Promise<Conversion>
  markConverted: (
    expense: PendingExpense,
    conversion: { baseAmount: number; rate: number },
  ) => Promise<boolean>
}

/**
 * Converts expenses saved while no rate was available, with the rate of the UTC day they were bought.
 * One expense failing is logged and left pending; the rest still convert. A currency and day that
 * stayed pending once is not retried in the same run, so an outage costs one timeout per pair, not
 * per expense. Returns how many converted.
 */
export async function convertPendingExpenses(deps: PendingDeps) {
  const unavailable = new Set<string>()
  let converted = 0
  for (const expense of await deps.findPending()) {
    const day = rateDay(expense.purchasedAt)
    const key = `${expense.originalCurrency} ${day}`
    if (unavailable.has(key)) continue
    try {
      const conversion = await deps.convert(
        Number(expense.originalAmount),
        expense.originalCurrency,
        day,
      )
      if (conversion.status !== 'converted') {
        unavailable.add(key)
        continue
      }
      if (await deps.markConverted(expense, conversion)) converted++
    } catch (error) {
      console.error(`Converting pending expense ${expense.id} failed; it stays pending`, error)
    }
  }
  return converted
}

if (import.meta.main) {
  // Nobody waits on the cron, and Frankfurter has taken over 3 s to answer around its 17:00 UTC run.
  const fetchCronRates = (date: string) => fetchRates(date, globalThis.fetch, 30_000)
  const env = parseDatabaseEnv(process.env)
  const database = createDb(env.DATABASE_URL)
  try {
    const { db } = database
    await runDailyJob({ fetchRates: fetchCronRates, saveRates: (rows) => saveRates(db, rows) })
    const converted = await convertPendingExpenses({
      findPending: () => findPendingExpenses(db),
      convert: (amount, currency, day) =>
        convertToBrl(
          {
            findRate: (rateCurrency, rateDayValue) => findRate(db, rateCurrency, rateDayValue),
            saveRates: (rows) => saveRates(db, rows),
            fetchRates: fetchCronRates,
          },
          amount,
          currency,
          day,
        ),
      markConverted: (expense, conversion) => markConverted(db, expense, conversion),
    })
    console.log(`daily job done; ${converted} pending expenses converted`)
  } catch (error) {
    console.error('daily job failed', error)
    process.exitCode = 1
  } finally {
    await database.close()
  }
}
