import { eq } from 'drizzle-orm'
import type { Database } from './client.ts'
import { processedUpdates } from './schema.ts'

/** Records the update as being handled. False means another delivery already claimed it. */
export async function claimUpdate(db: Database['db'], updateId: number) {
  const claimed = await db
    .insert(processedUpdates)
    .values({ updateId })
    .onConflictDoNothing()
    .returning({ updateId: processedUpdates.updateId })
  return claimed.length > 0
}

/** Drops a claim so Telegram's redelivery of a failed update is handled again. */
export async function releaseUpdate(db: Database['db'], updateId: number) {
  await db.delete(processedUpdates).where(eq(processedUpdates.updateId, updateId))
}
