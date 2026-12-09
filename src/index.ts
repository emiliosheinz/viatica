import { serve } from '@hono/node-server'
import { createApp } from './app.ts'
import { createDb } from './db/client.ts'
import { claimUpdate, releaseUpdate } from './db/updates.ts'
import { findUserByTelegramId } from './db/users.ts'
import { parseEnv } from './env.ts'

const env = parseEnv(process.env)
const database = createDb(env.DATABASE_URL)
const app = createApp({
  pingDb: database.ping,
  webhookSecret: env.TELEGRAM_WEBHOOK_SECRET,
  findUser: (telegramUserId) => findUserByTelegramId(database.db, telegramUserId),
  claimUpdate: (updateId) => claimUpdate(database.db, updateId),
  releaseUpdate: (updateId) => releaseUpdate(database.db, updateId),
  // ponytail: logs only until the add-expense flow (#14) handles messages.
  handleMessage: async ({ user, message }) => {
    console.log(
      `webhook: ${message.kind} ${message.messageId} in chat ${message.chatId} from user ${user.id}`,
    )
  },
})

const server = serve({ fetch: app.fetch, port: env.PORT }, ({ port }) => {
  console.log(`viatica listening on :${port}`)
})

let shuttingDown = false

function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  // Railway sends SIGKILL after its own grace period; exit before that even if a request hangs.
  setTimeout(() => process.exit(1), 10_000).unref()
  server.close(() => {
    database
      .close()
      .catch((error) => console.error('shutdown: failed to close database', error))
      .finally(() => process.exit(0))
  })
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
