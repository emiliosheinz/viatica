import { eq } from 'drizzle-orm'
import type { Database } from './client.ts'
import { users } from './schema.ts'

/** Finds the allowed user with this Telegram user id; undefined means the sender is not allowed. */
export async function findUserByTelegramId(db: Database['db'], telegramUserId: number) {
  const [user] = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(eq(users.telegramUserId, telegramUserId))
  return user
}
