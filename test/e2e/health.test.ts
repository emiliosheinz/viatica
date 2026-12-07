import { describe, expect, it } from 'vitest'

// Runs against a live server: the prod image via `pnpm e2e:up` by default, or any deploy via E2E_BASE_URL.
const baseUrl = process.env.E2E_BASE_URL ?? 'http://localhost:3001'

describe('deployed service', () => {
  it('reports healthy over HTTP', async () => {
    const response = await fetch(new URL('/health', baseUrl))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok', db: 'ok' })
  })
})
