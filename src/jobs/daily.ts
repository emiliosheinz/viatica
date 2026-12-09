import { createDb } from '../db/client.ts'
import { saveRates } from '../db/exchange-rates.ts'
import { parseDatabaseEnv } from '../env.ts'
import { fetchRates, type Rate } from '../fx/frankfurter.ts'

type Deps = {
  fetchRates: (date: 'latest') => Promise<Rate[]>
  saveRates: (rows: Rate[]) => Promise<void>
}

/** Saves Frankfurter's latest BRL rates, so logging an expense rarely has to fetch them. */
export async function runDailyJob(deps: Deps) {
  await deps.saveRates(await deps.fetchRates('latest'))
}

if (import.meta.main) {
  const env = parseDatabaseEnv(process.env)
  const database = createDb(env.DATABASE_URL)
  try {
    await runDailyJob({ fetchRates, saveRates: (rows) => saveRates(database.db, rows) })
    console.log('daily job done')
  } catch (error) {
    console.error('daily job failed', error)
    process.exitCode = 1
  } finally {
    await database.close()
  }
}
