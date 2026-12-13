import { describe, expect, it, vi } from 'vitest'
import { createApp } from './app.ts'

const baseDeps = {
  pingDb: async () => {},
  webhookSecret: 'webhook-secret',
  findUser: async () => undefined,
  claimUpdate: async () => true,
  releaseUpdate: async () => {},
  handleMessage: async () => {},
}
const token = 't'.repeat(32)

function setup() {
  const fetch = vi.fn(async () => new Response('served', { status: 200 }))
  return { app: createApp({ ...baseDeps, mcp: { token, fetch } }), fetch }
}

describe('/mcp', () => {
  it.each([
    ['no authorization header', {}],
    ['a wrong token', { authorization: `Bearer ${'x'.repeat(32)}` }],
    ['the token without the Bearer scheme', { authorization: token }],
  ])('returns 401 and serves nothing with %s', async (_, headers) => {
    const { app, fetch } = setup()

    const response = await app.request('/mcp', { method: 'POST', headers, body: '{}' })

    expect(response.status).toBe(401)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('hands an authorized request to the MCP handler', async () => {
    const { app, fetch } = setup()

    const response = await app.request('/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: '{}',
    })

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('served')
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('is not served when MCP is not configured', async () => {
    const app = createApp(baseDeps)

    const response = await app.request('/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    })

    expect(response.status).toBe(404)
  })
})
