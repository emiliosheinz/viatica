import { z } from 'zod'

// v2 covers 161 currencies, including ARS, COP and CLP, which the ECB-only v1 lacks.
const RATES_URL = 'https://api.frankfurter.dev/v2/rates?base=BRL'

const ratesSchema = z.array(
  z.object({
    date: z.iso.date(),
    base: z.literal('BRL'),
    quote: z.string(),
    rate: z.number().positive(),
  }),
)

export type Rate = { date: string; currency: string; rateToBrl: number }

/**
 * Rates for every currency Frankfurter quotes against BRL, on the given day or the latest one.
 * Frankfurter quotes BRL -> currency; the result is inverted to BRL per unit of the currency.
 * Throws on a network error, a non-2xx status, a timeout or an unexpected body. The default
 * timeout keeps a slow Frankfurter from pushing expense logging past its 10 s budget.
 */
export async function fetchRates(
  date: 'latest' | string,
  fetchFn = globalThis.fetch,
  timeoutMs = 3000,
): Promise<Rate[]> {
  const url = date === 'latest' ? RATES_URL : `${RATES_URL}&date=${date}`
  const response = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw new Error(`Frankfurter rates request failed (HTTP ${response.status})`)

  const rows = ratesSchema.parse(await response.json())
  return (
    rows
      // v2 also quotes crypto with longer codes (USDT, AAVE); only ISO 4217 codes fit currency columns.
      .filter((row) => /^[A-Z]{3}$/.test(row.quote))
      // Rounded to the column's 8 decimals, so a fetched rate converts exactly like the saved one.
      .map((row) => ({
        date: row.date,
        currency: row.quote,
        rateToBrl: Number((1 / row.rate).toFixed(8)),
      }))
      .filter((row) => row.rateToBrl > 0)
  )
}
