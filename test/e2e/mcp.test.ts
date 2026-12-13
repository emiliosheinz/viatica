import { describe, expect, it } from 'vitest'

// Runs against a live server: the prod image via `pnpm e2e:up` by default, or any deploy via
// E2E_BASE_URL with its token in E2E_MCP_TOKEN.
const baseUrl = process.env.E2E_BASE_URL ?? 'http://localhost:3001'
const token = process.env.E2E_MCP_TOKEN ?? 'dummy-mcp-token-at-least-32-characters'

function post(body: object, headers: Record<string, string> = {}) {
  return fetch(new URL('/mcp', baseUrl), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
      ...headers,
    },
    body: JSON.stringify(body),
  })
}

async function rpcResult(response: Response) {
  const text = await response.text()
  const data = text.split('\n').find((line) => line.startsWith('data: '))
  return JSON.parse(data ? data.slice(6) : text).result
}

describe('MCP endpoint', () => {
  it('rejects a request without the token', async () => {
    const response = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' })

    expect(response.status).toBe(401)
  })

  it('lists the read-only tools and runs one with the token', async () => {
    const auth = { authorization: `Bearer ${token}` }

    const list = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, auth)
    expect(list.status).toBe(200)
    const { tools } = await rpcResult(list)
    expect(tools.map((tool: { name: string }) => tool.name).sort()).toEqual([
      'get_budgets',
      'get_monthly_summary',
      'get_today_balance',
      'list_expenses',
    ])

    const call = await post(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'get_budgets', arguments: {} },
      },
      auth,
    )
    const result = await rpcResult(call)
    expect(result.isError).toBeFalsy()
    expect(Array.isArray(result.structuredContent.budgets)).toBe(true)
  })
})
