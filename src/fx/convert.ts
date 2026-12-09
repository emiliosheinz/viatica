import type { Rate } from './frankfurter.ts'

type Deps = {
  findRate: (currency: string, day: string) => Promise<Rate | undefined>
  saveRates: (rows: Rate[]) => Promise<void>
  fetchRates: (date: string) => Promise<Rate[]>
}

export type Conversion =
  | { status: 'converted'; baseAmount: number; rate: number }
  | { status: 'pending' }

/** The day whose rate converts an expense: the UTC date it was bought. Rates are daily, so the offset is irrelevant. */
export function rateDay(purchasedAt: Date) {
  return purchasedAt.toISOString().slice(0, 10)
}

/**
 * Converts an amount to BRL with the rate for `day` (see rateDay): a saved rate, else a historical
 * Frankfurter fetch that is saved for next time. Never throws: any failure logs and returns pending,
 * so an expense is still recorded and a later retry converts it.
 */
export async function convertToBrl(
  deps: Deps,
  amount: number,
  currency: string,
  day: string,
): Promise<Conversion> {
  if (currency === 'BRL') return converted(amount, 1)

  try {
    const saved = await deps.findRate(currency, day)
    if (saved) return converted(amount, saved.rateToBrl)

    const fetched = await deps.fetchRates(day)
    await deps.saveRates(fetched)
    const rate = fetched.find((row) => row.currency === currency)
    if (rate) return converted(amount, rate.rateToBrl)

    console.error(`No ${currency} rate for ${day}; expense stays pending`)
  } catch (error) {
    console.error(`Converting ${currency} for ${day} failed; expense stays pending`, error)
  }
  return { status: 'pending' }
}

function converted(amount: number, rate: number): Conversion {
  // ponytail: float cents rounding; a half-cent product can round down. Decimal math if it ever matters.
  return { status: 'converted', baseAmount: Math.round(amount * rate * 100) / 100, rate }
}
