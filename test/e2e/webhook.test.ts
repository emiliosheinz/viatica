import { describe, expect, it } from 'vitest'

// Runs against a live server: the prod image via `pnpm e2e:up` by default, or any deploy via E2E_BASE_URL.
const baseUrl = process.env.E2E_BASE_URL ?? 'http://localhost:3001'

describe('Telegram webhook', () => {
  it('rejects an update without the secret token', async () => {
    const response = await fetch(new URL('/telegram/webhook', baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ update_id: 1 }),
    })

    expect(response.status).toBe(401)
  })
})
