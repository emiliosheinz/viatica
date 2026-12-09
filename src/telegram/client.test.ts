import { describe, expect, it } from 'vitest'
import { createTelegramClient } from './client.ts'

type Call = { url: string; init: RequestInit }

function fakeTelegram(status: number, body: string) {
  const calls: Call[] = []
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    return new Response(body, { status })
  }
  return { fetch: fetch as typeof globalThis.fetch, calls }
}

const sent = JSON.stringify({
  ok: true,
  result: { message_id: 777, chat: { id: -100123 }, date: 1 },
})

describe('sendMessage', () => {
  it('posts the chat id and text as JSON to the bot sendMessage URL', async () => {
    const telegram = fakeTelegram(200, sent)
    const client = createTelegramClient({ token: '123:abc', fetch: telegram.fetch })

    await client.sendMessage({ chatId: -100123, text: 'oi' })

    expect(telegram.calls).toHaveLength(1)
    const [call] = telegram.calls
    expect(call?.url).toBe('https://api.telegram.org/bot123:abc/sendMessage')
    expect(call?.init.method).toBe('POST')
    expect(new Headers(call?.init.headers).get('content-type')).toBe('application/json')
    expect(JSON.parse(String(call?.init.body))).toEqual({ chat_id: -100123, text: 'oi' })
  })

  it('replies to a message even if that message was deleted', async () => {
    const telegram = fakeTelegram(200, sent)
    const client = createTelegramClient({ token: '123:abc', fetch: telegram.fetch })

    await client.sendMessage({ chatId: -100123, text: 'oi', replyToMessageId: 42 })

    expect(JSON.parse(String(telegram.calls[0]?.init.body))).toEqual({
      chat_id: -100123,
      text: 'oi',
      reply_parameters: { message_id: 42, allow_sending_without_reply: true },
    })
  })

  it('returns the id of the sent message', async () => {
    const client = createTelegramClient({ token: '123:abc', fetch: fakeTelegram(200, sent).fetch })

    await expect(client.sendMessage({ chatId: -100123, text: 'oi' })).resolves.toEqual({
      messageId: 777,
    })
  })

  it("throws with Telegram's description when the request is rejected", async () => {
    const body = JSON.stringify({
      ok: false,
      error_code: 400,
      description: 'Bad Request: chat not found',
    })
    const client = createTelegramClient({ token: '123:abc', fetch: fakeTelegram(400, body).fetch })

    await expect(client.sendMessage({ chatId: -100123, text: 'oi' })).rejects.toThrow(
      new Error('Telegram sendMessage failed (HTTP 400): Bad Request: chat not found'),
    )
  })

  it.each([
    ['a non-JSON body', 502, '<html>Bad Gateway</html>'],
    ['a success without an integer message id', 200, '{"ok":true,"result":{"message_id":"x"}}'],
    ['a failure without a description', 429, '{"ok":false}'],
  ])('throws with the HTTP status on %s', async (_, status, body) => {
    const client = createTelegramClient({
      token: '123:abc',
      fetch: fakeTelegram(status, body).fetch,
    })

    await expect(client.sendMessage({ chatId: -100123, text: 'oi' })).rejects.toThrow(
      new Error(`Telegram sendMessage failed (HTTP ${status})`),
    )
  })

  it.each([
    ['as is', 'Unauthorized for 123:SECRET'],
    ['URL-encoded', 'Unauthorized for 123%3ASECRET'],
  ])('hides the token when the description echoes it %s', async (_, description) => {
    const body = JSON.stringify({ ok: false, error_code: 401, description })
    const client = createTelegramClient({
      token: '123:SECRET',
      fetch: fakeTelegram(401, body).fetch,
    })

    await expect(client.sendMessage({ chatId: -100123, text: 'oi' })).rejects.toThrow(
      new Error('Telegram sendMessage failed (HTTP 401): Unauthorized for [redacted]'),
    )
  })

  it('hides the token when the request itself fails', async () => {
    const fetch = async () => {
      throw new TypeError(
        'Failed to parse URL from https://api.telegram.org/bot123:SECRET/sendMessage',
      )
    }
    const client = createTelegramClient({ token: '123:SECRET', fetch })

    const error = await client.sendMessage({ chatId: -100123, text: 'oi' }).then(
      () => expect.unreachable('sendMessage should have been rejected'),
      (error: unknown) => error as Error,
    )

    expect(error.message).toBe(
      'Telegram sendMessage request failed: Failed to parse URL from https://api.telegram.org/bot[redacted]/sendMessage',
    )
    expect(error.cause).toBeUndefined()
  })
})
