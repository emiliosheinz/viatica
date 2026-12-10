import { z } from 'zod'
import { daysInMonth } from '../time/timezone.ts'

export const DURATION_UNITS = ['day', 'week', 'month', 'year'] as const

/** How long a stay lasts as the message states it ('3 meses' is 3 months). */
export const durationSchema = z.object({
  count: z.number().int().positive().max(1000),
  unit: z.enum(DURATION_UNITS),
})

export type Duration = z.infer<typeof durationSchema>

/**
 * The day ('YYYY-MM-DD') a stay of `duration` starting on `start` ends: days and weeks add days,
 * months and years add calendar months, landing on the target month's last day when it has no such
 * day (31/01 + 1 month is 28/02).
 */
export function stayEnd(start: string, duration: Duration) {
  const [year = 0, month = 1, day = 1] = start.split('-').map(Number)
  if (duration.unit === 'day' || duration.unit === 'week') {
    const days = duration.count * (duration.unit === 'week' ? 7 : 1)
    return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
  }
  const months = duration.count * (duration.unit === 'year' ? 12 : 1)
  const index = month - 1 + months
  const target = `${year + Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`
  const lastDay = daysInMonth(`${target}-01`)
  return `${target}-${String(Math.min(day, lastDay)).padStart(2, '0')}`
}
