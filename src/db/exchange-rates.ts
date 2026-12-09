import { and, desc, eq, gte, lte, sql } from 'drizzle-orm'
import type { Rate } from '../fx/frankfurter.ts'
import type { Database } from './client.ts'
import { exchangeRates } from './schema.ts'

/** Stores rates, replacing a saved rate for the same day and currency. */
export async function saveRates(db: Database['db'], rows: Rate[]) {
  if (rows.length === 0) return
  await db
    .insert(exchangeRates)
    .values(rows.map((row) => ({ ...row, rateToBrl: String(row.rateToBrl) })))
    .onConflictDoUpdate({
      target: [exchangeRates.date, exchangeRates.currency],
      set: { rateToBrl: sql`excluded.rate_to_brl`, source: sql`excluded.source` },
    })
}

/**
 * The newest saved rate for the currency on `day` (YYYY-MM-DD) or up to 4 days before it, so a
 * weekend or holiday gap uses the last published rate. Undefined when none is that recent.
 */
export async function findRate(db: Database['db'], currency: string, day: string) {
  const [row] = await db
    .select()
    .from(exchangeRates)
    .where(
      and(
        eq(exchangeRates.currency, currency),
        lte(exchangeRates.date, day),
        gte(exchangeRates.date, sql`${day}::date - 4`),
      ),
    )
    .orderBy(desc(exchangeRates.date))
    .limit(1)
  if (!row) return undefined
  return { date: row.date, currency: row.currency, rateToBrl: Number(row.rateToBrl) }
}
