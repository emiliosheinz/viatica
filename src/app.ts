import { Hono } from 'hono'

type Deps = {
  pingDb: () => Promise<void>
}

export function createApp({ pingDb }: Deps) {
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

  return app
}
