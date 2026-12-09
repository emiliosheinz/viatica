import { afterAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.ts'
import { createDb } from '../../src/db/client.ts'
import { runMigrations } from '../../src/db/migrate.ts'
import { parseEnv } from '../../src/env.ts'

const { DATABASE_URL } = parseEnv(process.env)
const database = createDb(DATABASE_URL)

afterAll(() => database.close())

const webhookDeps = {
  webhookSecret: 'webhook-secret',
  findUser: async () => undefined,
  claimUpdate: async () => true,
  releaseUpdate: async () => {},
  handleMessage: async () => {},
}

describe('database', () => {
  it('applies migrations idempotently', async () => {
    await runMigrations(DATABASE_URL)
    await expect(runMigrations(DATABASE_URL)).resolves.toBeUndefined()
  })

  it('serves a healthy /health against a real database', async () => {
    const app = createApp({ ...webhookDeps, pingDb: database.ping })

    const response = await app.request('/health')

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok', db: 'ok' })
  })

  it('serves 503 when the database is unreachable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const unreachable = createDb('postgres://nobody:nothing@127.0.0.1:1/none')
    const app = createApp({ ...webhookDeps, pingDb: unreachable.ping })

    const response = await app.request('/health')

    expect(response.status).toBe(503)
    await unreachable.close()
  })
})
