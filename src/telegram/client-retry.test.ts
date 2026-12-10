import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTelegramClient } from './client.ts'

const token = '123:SECRET'
const ok = () => new Response(JSON.stringify({ ok: true, result: { message_id: 7 } }))

function sequence(...steps: Array<() => Response | Promise<Response>>) {
  let calls = 0
  const fetch = (async () => {
    const step = steps[calls++]
    if (!step) throw new Error('unexpected extra fetch')
    return step()
  }) as unknown as typeof globalThis.fetch
  return { fetch, calls: () => calls }
}

const networkFailure = () => {
  throw new TypeError('fetch failed')
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('sendMessage retry', () => {
  it('retries once after a network failure and returns the second result', async () => {
    const telegram = sequence(networkFailure, ok)
    const client = createTelegramClient({ token, fetch: telegram.fetch })
    const result = client.sendMessage({ chatId: 1, text: 'segredo' })
    await vi.advanceTimersByTimeAsync(300)
    await expect(result).resolves.toEqual({ messageId: 7 })
    expect(telegram.calls()).toBe(2)
    const logged = vi.mocked(console.error).mock.calls.flat().join(' ')
    expect(logged).toContain('retrying')
    expect(logged).not.toContain('segredo')
    expect(logged).not.toContain('SECRET')
  })

  it('fails after a second network failure without a third attempt', async () => {
    const telegram = sequence(networkFailure, networkFailure)
    const client = createTelegramClient({ token, fetch: telegram.fetch })
    const caught = client.sendMessage({ chatId: 1, text: 'oi' }).catch((e: Error) => e.message)
    await vi.advanceTimersByTimeAsync(300)
    expect(await caught).toBe('Telegram sendMessage request failed: fetch failed')
    expect(telegram.calls()).toBe(2)
  })

  it('does not retry after an HTTP error response', async () => {
    const telegram = sequence(() => new Response('{"ok":false}', { status: 502 }))
    const client = createTelegramClient({ token, fetch: telegram.fetch })
    await expect(client.sendMessage({ chatId: 1, text: 'oi' })).rejects.toThrow('HTTP 502')
    expect(telegram.calls()).toBe(1)
  })

  it('does not retry after the timeout abort', async () => {
    let calls = 0
    const hanging = ((_url: string, init: RequestInit) => {
      calls++
      return new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      })
    }) as unknown as typeof fetch
    const client = createTelegramClient({ token, fetch: hanging })
    const caught = client.sendMessage({ chatId: 1, text: 'oi' }).catch((e: Error) => e.message)
    await vi.advanceTimersByTimeAsync(5000)
    expect(await caught).toContain('request failed')
    expect(calls).toBe(1)
  })

  it('keeps the retry inside the single 5 second budget', async () => {
    let calls = 0
    const hangOnRetry = ((_url: string, init: RequestInit) => {
      if (++calls === 1) throw new TypeError('fetch failed')
      return new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      })
    }) as unknown as typeof fetch
    const client = createTelegramClient({ token, fetch: hangOnRetry })
    let settled = false
    const caught = client
      .sendMessage({ chatId: 1, text: 'oi' })
      .catch((e: Error) => e.message)
      .finally(() => {
        settled = true
      })
    await vi.advanceTimersByTimeAsync(4999)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await caught).toContain('request failed')
    expect(calls).toBe(2)
  })
})
