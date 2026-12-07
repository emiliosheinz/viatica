import { describe, expect, it, vi } from 'vitest'
import { createApp } from './app.ts'

describe('GET /health', () => {
  it('returns 200 when the database answers', async () => {
    const app = createApp({ pingDb: async () => {} })

    const response = await app.request('/health')

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok', db: 'ok' })
  })

  it('returns 503 when the database ping fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const app = createApp({
      pingDb: async () => {
        throw new Error('connection refused')
      },
    })

    const response = await app.request('/health')

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ status: 'error', db: 'error' })
  })
})
