import { eq, sql } from 'drizzle-orm'
import { resolveTimezone } from '../time/timezone.ts'
import type { Database } from './client.ts'
import { settings } from './schema.ts'

/** The group's IANA timezone, e.g. 'America/Sao_Paulo'. */
export async function getTimezone(db: Database['db']) {
  const [row] = await db.select({ timezone: settings.timezone }).from(settings)
  if (!row) throw new Error('settings row is missing; migrations seed it')
  return row.timezone
}

/**
 * Changes the group's timezone and records who changed it. Throws RangeError, writing nothing,
 * when the name is not an IANA timezone. Returns the name as stored ('europe/lisbon' -> 'Europe/Lisbon').
 */
export async function setTimezone(db: Database['db'], timezone: string, userId: number) {
  const resolved = resolveTimezone(timezone)
  const [row] = await db
    .update(settings)
    .set({ timezone: resolved, updatedAt: sql`now()`, updatedBy: userId })
    .where(eq(settings.id, 1))
    .returning({ timezone: settings.timezone })
  if (!row) throw new Error('settings row is missing; migrations seed it')
  return row.timezone
}
