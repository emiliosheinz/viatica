import { and, desc, eq, gt, inArray } from 'drizzle-orm'
import type { Database } from './client.ts'
import { pendingRequests } from './schema.ts'

export type NewPendingRequest = Omit<typeof pendingRequests.$inferInsert, 'id' | 'createdAt'>
// payload is optional so requests of the types that carry none need not spell it out.
export type PendingRequest = Omit<typeof pendingRequests.$inferSelect, 'payload'> & {
  payload?: unknown
}

export async function createPendingRequest(db: Database['db'], row: NewPendingRequest) {
  await db.insert(pendingRequests).values(row)
}

/** The request the bot message asked for this user, or undefined when there is none or it expired at `at`. */
export async function findPendingRequest(
  db: Database['db'],
  query: Pick<PendingRequest, 'telegramBotMessageId' | 'userId' | 'type'> & { at: Date },
) {
  const [row] = await db
    .select()
    .from(pendingRequests)
    .where(
      and(
        eq(pendingRequests.telegramBotMessageId, query.telegramBotMessageId),
        eq(pendingRequests.userId, query.userId),
        eq(pendingRequests.type, query.type),
        gt(pendingRequests.expiresAt, query.at),
      ),
    )
  return row
}

/** The user's unexpired currency and dates questions asked about the message sent at `originalSentAt`, as of `at`. */
export async function findPendingRequestsForMessage(
  db: Database['db'],
  query: Pick<PendingRequest, 'userId' | 'originalSentAt'> & { at: Date },
) {
  return db
    .select()
    .from(pendingRequests)
    .where(
      and(
        eq(pendingRequests.userId, query.userId),
        eq(pendingRequests.originalSentAt, query.originalSentAt),
        inArray(pendingRequests.type, ['currency', 'dates']),
        gt(pendingRequests.expiresAt, query.at),
      ),
    )
}

/** The user's request of any type the bot message asked, expired or not. */
export async function findAnyPendingRequest(
  db: Database['db'],
  query: Pick<PendingRequest, 'telegramBotMessageId' | 'userId'>,
) {
  const [row] = await db
    .select()
    .from(pendingRequests)
    .where(
      and(
        eq(pendingRequests.telegramBotMessageId, query.telegramBotMessageId),
        eq(pendingRequests.userId, query.userId),
      ),
    )
  return row
}

/** The user's most recent unexpired request of this type (of any type when omitted), or undefined when there is none at `at`. */
export async function findLatestPendingRequest(
  db: Database['db'],
  query: Pick<PendingRequest, 'userId'> & Partial<Pick<PendingRequest, 'type'>> & { at: Date },
) {
  const [row] = await db
    .select()
    .from(pendingRequests)
    .where(
      and(
        eq(pendingRequests.userId, query.userId),
        query.type === undefined ? undefined : eq(pendingRequests.type, query.type),
        gt(pendingRequests.expiresAt, query.at),
      ),
    )
    .orderBy(desc(pendingRequests.createdAt))
    .limit(1)
  return row
}

/** Closes the user's request asked by this bot message, expired or not. */
export async function deletePendingRequest(
  db: Database['db'],
  query: Pick<PendingRequest, 'telegramBotMessageId' | 'userId'>,
) {
  await db
    .delete(pendingRequests)
    .where(
      and(
        eq(pendingRequests.telegramBotMessageId, query.telegramBotMessageId),
        eq(pendingRequests.userId, query.userId),
      ),
    )
}

/** Expires every request of this type the user has open, so a reply to one is told it expired. */
export async function expirePendingRequestsOfType(
  db: Database['db'],
  query: Pick<PendingRequest, 'userId' | 'type'> & { at: Date },
) {
  await db
    .update(pendingRequests)
    .set({ expiresAt: query.at })
    .where(
      and(
        eq(pendingRequests.userId, query.userId),
        eq(pendingRequests.type, query.type),
        gt(pendingRequests.expiresAt, query.at),
      ),
    )
}
