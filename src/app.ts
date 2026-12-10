import { createHash, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { parseUpdate, type TelegramMessage } from './telegram/update.ts'

type User = { id: number; name: string }

type Deps = {
  pingDb: () => Promise<void>
  webhookSecret: string
  findUser: (telegramUserId: number) => Promise<User | undefined>
  claimUpdate: (updateId: number) => Promise<boolean>
  releaseUpdate: (updateId: number) => Promise<void>
  handleMessage: (input: { user: User; message: TelegramMessage }) => Promise<void>
  /** The MCP endpoint for Grok; /mcp is not served without it. */
  mcp?: { token: string; fetch: (request: Request) => Promise<Response> }
}

export function createApp({
  pingDb,
  webhookSecret,
  findUser,
  claimUpdate,
  releaseUpdate,
  handleMessage,
  mcp,
}: Deps) {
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

    let claimed = false
    try {
      const user = await findUser(message.telegramUserId)
      if (!user) {
        console.log(`webhook: ignored message from telegram_user_id ${message.telegramUserId}`)
        return c.body(null, 200)
      }
      claimed = await claimUpdate(message.updateId)
      if (!claimed) {
        console.log(`webhook: skipped redelivered update ${message.updateId}`)
        return c.body(null, 200)
      }
      await handleMessage({ user, message })
      return c.body(null, 200)
    } catch (error) {
      // 500 so Telegram redelivers the update; the claim is released so the redelivery is handled.
      console.error('webhook: failed to handle update', error)
      if (claimed) {
        await releaseUpdate(message.updateId).catch((releaseError) =>
          console.error(`webhook: failed to release update ${message.updateId}`, releaseError),
        )
      }
      return c.body(null, 500)
    }
  })

  if (mcp) {
    app.all('/mcp', async (c) => {
      const token = c.req.header('authorization')?.match(/^Bearer (.+)$/i)?.[1] ?? ''
      if (!secretsMatch(token, mcp.token)) return c.body(null, 401)
      return mcp.fetch(c.req.raw)
    })
  }

  return app
}

// Hashing first gives timingSafeEqual equal-length inputs, so the secret's length does not leak.
function secretsMatch(received: string, expected: string) {
  const digest = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(received), digest(expected))
}
