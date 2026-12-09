import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTelegramClient } from './client.ts'

const token = '123:SECRET'

const hangingFetch = ((url: string, init: RequestInit) =>
  new Promise((_, reject) => {
    init.signal?.addEventListener('abort', () => reject(new Error(`aborted fetching ${url}`)))
  })) as unknown as typeof fetch

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('sendMessage timeout', () => {
  it('rejects with the request-failed error when fetch hangs for 5 seconds', async () => {
    const client = createTelegramClient({ token, fetch: hangingFetch })
    const result = client.sendMessage({ chatId: 1, text: 'oi' })
    let settled = false
    result
      .catch(() => {})
      .finally(() => {
        settled = true
      })
    const assertion = expect(result).rejects.toThrow('Telegram sendMessage request failed')
    await vi.advanceTimersByTimeAsync(4999)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await assertion
  })

  it('does not leak the bot token in the timeout error', async () => {
    const client = createTelegramClient({ token, fetch: hangingFetch })
    const result = client.sendMessage({ chatId: 1, text: 'oi' })
    const caught = result.catch((error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(5000)
    expect(await caught).not.toContain('SECRET')
  })

  it('does not abort a request that resolves before the limit', async () => {
    let signal: AbortSignal | null | undefined
    const fastFetch = (async (_url: string, init: RequestInit) => {
      signal = init.signal
      return new Response(JSON.stringify({ ok: true, result: { message_id: 7 } }))
    }) as unknown as typeof fetch
    const client = createTelegramClient({ token, fetch: fastFetch })
    await expect(client.sendMessage({ chatId: 1, text: 'oi' })).resolves.toEqual({ messageId: 7 })
    await vi.advanceTimersByTimeAsync(5000)
    expect(signal?.aborted).toBe(false)
  })
})
