import { createHash, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { parseUpdate, type TelegramMessage } from './telegram/update.ts'

type User = { id: number; name: string }

type Deps = {
  pingDb: () => Promise<void>
  webhookSecret: string
  findUser: (telegramUserId: number) => Promise<User | undefined>
  handleMessage: (input: { user: User; message: TelegramMessage }) => Promise<void>
}

export function createApp({ pingDb, webhookSecret, findUser, handleMessage }: Deps) {
  const app = new Hono()

  app.get('/health', async (c) => {
    try {
      await pingDb()
      return c.json({ status: 'ok', db: 'ok' })
    } catch (error) {
      console.error('health: database ping failed', error)
      return c.json({ status: 'error', db: 'error' }, 503)
    }
  })

  app.post('/telegram/webhook', async (c) => {
    const secret = c.req.header('x-telegram-bot-api-secret-token') ?? ''
    if (!secretsMatch(secret, webhookSecret)) return c.body(null, 401)

    let message: TelegramMessage | null
    try {
      message = parseUpdate(await c.req.json())
    } catch (error) {
      // 200 so Telegram does not redeliver a payload that will never parse.
      console.error('webhook: invalid update', error)
      return c.body(null, 200)
    }
    if (!message) return c.body(null, 200)

    try {
      const user = await findUser(message.telegramUserId)
      if (!user) {
        console.log(`webhook: ignored message from telegram_user_id ${message.telegramUserId}`)
        return c.body(null, 200)
      }
      await handleMessage({ user, message })
      return c.body(null, 200)
    } catch (error) {
      // 500 so Telegram redelivers the update.
      console.error('webhook: failed to handle update', error)
      return c.body(null, 500)
    }
  })

  return app
}

// Hashing first gives timingSafeEqual equal-length inputs, so the secret's length does not leak.
function secretsMatch(received: string, expected: string) {
  const digest = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(received), digest(expected))
}
