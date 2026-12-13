import { asc, desc, eq, lte } from 'drizzle-orm'
import type { Database } from './client.ts'
import { splits } from './schema.ts'

/** One person's whole-percent share of the expenses. */
export type Share = { userId: number; percent: number }

/** A split as stored: the month it starts ('YYYY-MM-01') and each person's share, oldest user first. */
export type Split = { effectiveFrom: string; shares: Share[] }

/** The split one message stored, or null when it stored none. */
export async function findSplitByMessage(db: Database['db'], telegramUserMessageId: number) {
  const rows = await db
    .select({
      userId: splits.userId,
      percent: splits.percent,
      effectiveFrom: splits.effectiveFrom,
    })
    .from(splits)
    .where(eq(splits.telegramUserMessageId, telegramUserMessageId))
    .orderBy(asc(splits.userId))
  const [first] = rows
  if (!first) return null
  return {
    effectiveFrom: first.effectiveFrom,
    shares: rows.map(({ userId, percent }) => ({ userId, percent })),
  } satisfies Split
}

/**
 * Records a split from a month's first day ('YYYY-MM-01') on; earlier months keep theirs. Returns
 * the stored split: the one already set by this message when it is a redelivery.
 */
export async function setSplit(
  db: Database['db'],
  input: { shares: Share[]; effectiveFrom: string; userId: number; telegramUserMessageId: number },
): Promise<Split> {
  const sum = input.shares.reduce((total, share) => total + share.percent, 0)
  if (sum !== 100) throw new RangeError(`Shares must add up to 100, got ${sum}`)
  await db
    .insert(splits)
    .values(
      input.shares.map((share) => ({
        userId: share.userId,
        percent: share.percent,
        effectiveFrom: input.effectiveFrom,
        createdBy: input.userId,
        telegramUserMessageId: input.telegramUserMessageId,
      })),
    )
    .onConflictDoNothing()
  const stored = await findSplitByMessage(db, input.telegramUserMessageId)
  if (!stored) throw new Error('split insert left no rows')
  return stored
}

/**
 * The split of the month starting on `monthStart` ('YYYY-MM-01'): the latest one effective on or
 * before it, the last stored winning within the same month. Null when none was set by then.
 */
export async function getSplitForMonth(db: Database['db'], monthStart: string) {
  const [latest] = await db
    .select({ telegramUserMessageId: splits.telegramUserMessageId })
    .from(splits)
    .where(lte(splits.effectiveFrom, monthStart))
    .orderBy(desc(splits.effectiveFrom), desc(splits.createdAt), desc(splits.id))
    .limit(1)
  return latest ? findSplitByMessage(db, latest.telegramUserMessageId) : null
}
