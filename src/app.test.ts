import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from './app.ts'

const webhookDeps = {
  webhookSecret: 'webhook-secret',
  findUser: async () => undefined,
  claimUpdate: async () => true,
  releaseUpdate: async () => {},
  handleMessage: async () => {},
}

describe('GET /health', () => {
  it('returns 200 when the database answers', async () => {
    const app = createApp({ ...webhookDeps, pingDb: async () => {} })

    const response = await app.request('/health')

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok', db: 'ok' })
  })

  it('returns 503 when the database ping fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const app = createApp({
      ...webhookDeps,
      pingDb: async () => {
        throw new Error('connection refused')
      },
    })

    const response = await app.request('/health')

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ status: 'error', db: 'error' })
  })
})

describe('POST /telegram/webhook', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const ana = { id: 1, name: 'Ana' }
  const update = {
    update_id: 9,
    message: {
      message_id: 42,
      date: 1_765_000_000,
      chat: { id: -100123, type: 'supergroup' },
      from: { id: 555, is_bot: false },
      text: 'spent 15 reais on lunch',
      reply_to_message: { message_id: 7, date: 1, chat: { id: -100123, type: 'supergroup' } },
    },
  }

  function setup(overrides: Partial<Parameters<typeof createApp>[0]> = {}) {
    const findUser = vi.fn(async (telegramUserId: number) =>
      telegramUserId === 555 ? ana : undefined,
    )
    const handleMessage = vi.fn(async () => {})
    // Behaves like the processed_updates table: each update id can be claimed once until released.
    const claimed = new Set<number>()
    const claimUpdate = vi.fn(async (updateId: number) => {
      if (claimed.has(updateId)) return false
      claimed.add(updateId)
      return true
    })
    const releaseUpdate = vi.fn(async (updateId: number) => {
      claimed.delete(updateId)
    })
    const app = createApp({
      pingDb: async () => {},
      webhookSecret: 'webhook-secret',
      findUser,
      claimUpdate,
      releaseUpdate,
      handleMessage,
      ...overrides,
    })
    const post = (body: unknown, secret: string | null = 'webhook-secret') =>
      app.request('/telegram/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(secret !== null && { 'x-telegram-bot-api-secret-token': secret }),
        },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      })
    return { post, findUser, claimUpdate, releaseUpdate, handleMessage }
  }

  it('hands an allowlisted group message to the handler and returns 200', async () => {
    const { post, handleMessage } = setup()

    const response = await post(update)

    expect(response.status).toBe(200)
    expect(handleMessage).toHaveBeenCalledTimes(1)
    expect(handleMessage).toHaveBeenCalledWith({
      user: ana,
      message: {
        updateId: 9,
        kind: 'message',
        messageId: 42,
        chatId: -100123,
        telegramUserId: 555,
        text: 'spent 15 reais on lunch',
        sentAt: new Date(1_765_000_000 * 1000),
        replyToMessageId: 7,
      },
    })
  })

  it('hands an edited message to the handler as an edit', async () => {
    const { post, handleMessage } = setup()

    await post({ update_id: 10, edited_message: update.message })

    expect(handleMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({ kind: 'edited', messageId: 42 }),
      }),
    )
  })

  it.each([
    ['missing', null],
    ['wrong', 'not-the-secret'],
    ['a prefix of the real one', 'webhook'],
  ])('returns 401 without reading the update when the secret is %s', async (_, secret) => {
    const { post, findUser, handleMessage } = setup()

    const response = await post(update, secret)

    expect(response.status).toBe(401)
    expect(findUser).not.toHaveBeenCalled()
    expect(handleMessage).not.toHaveBeenCalled()
  })

  it('returns 401 for a bad secret even when the body is not JSON', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { post } = setup()

    const response = await post('{not json', 'wrong')

    expect(response.status).toBe(401)
    expect(error).not.toHaveBeenCalled()
  })

  it('ignores a sender who is not allowlisted and logs their Telegram user id', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { post, handleMessage } = setup()
    const stranger = { ...update, message: { ...update.message, from: { id: 999, is_bot: false } } }

    const response = await post(stranger)

    expect(response.status).toBe(200)
    expect(handleMessage).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith(expect.stringContaining('999'))
  })

  it('ignores a private-chat message from an allowlisted user', async () => {
    const { post, findUser, handleMessage } = setup()
    const privateChat = {
      ...update,
      message: { ...update.message, chat: { id: 555, type: 'private' } },
    }

    const response = await post(privateChat)

    expect(response.status).toBe(200)
    expect(findUser).not.toHaveBeenCalled()
    expect(handleMessage).not.toHaveBeenCalled()
  })

  it('ignores a non-text message', async () => {
    const { post, handleMessage } = setup()
    const photo = { ...update, message: { ...update.message, text: undefined, photo: [] } }

    const response = await post(photo)

    expect(response.status).toBe(200)
    expect(handleMessage).not.toHaveBeenCalled()
  })

  it.each([
    ['invalid JSON', '{not json'],
    ['a payload that is not a Telegram update', { hello: 'world' }],
  ])('logs an error and returns 200 for %s', async (_, body) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { post, handleMessage } = setup()

    const response = await post(body)

    expect(response.status).toBe(200)
    expect(error).toHaveBeenCalled()
    expect(handleMessage).not.toHaveBeenCalled()
  })

  it('logs an error and returns 500 when the handler throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { post } = setup({
      handleMessage: async () => {
        throw new Error('boom')
      },
    })

    const response = await post(update)

    expect(response.status).toBe(500)
    expect(error).toHaveBeenCalled()
  })

  it('returns 500 when the user lookup fails, so Telegram retries', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { post, handleMessage } = setup({
      findUser: async () => {
        throw new Error('connection refused')
      },
    })

    const response = await post(update)

    expect(response.status).toBe(500)
    expect(error).toHaveBeenCalled()
    expect(handleMessage).not.toHaveBeenCalled()
  })

  describe('redeliveries', () => {
    it('handles an update once when Telegram delivers it twice', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const { post, handleMessage } = setup()

      const first = await post(update)
      const second = await post(update)

      expect(first.status).toBe(200)
      expect(second.status).toBe(200)
      expect(handleMessage).toHaveBeenCalledTimes(1)
    })

    it('returns 200 without handling an update that is already claimed', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const { post, handleMessage } = setup({ claimUpdate: async () => false })

      const response = await post(update)

      expect(response.status).toBe(200)
      expect(handleMessage).not.toHaveBeenCalled()
    })

    it('handles a message and then its edit, which share the message id', async () => {
      const { post, claimUpdate, handleMessage } = setup()

      await post(update)
      await post({ update_id: 10, edited_message: update.message })

      expect(claimUpdate.mock.calls).toEqual([[9], [10]])
      expect(handleMessage).toHaveBeenCalledTimes(2)
      expect(handleMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          message: expect.objectContaining({ kind: 'edited', messageId: 42 }),
        }),
      )
    })

    it('releases the claim and returns 500 when the handler throws, so the retry is handled', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const { post, releaseUpdate, handleMessage } = setup()
      handleMessage.mockRejectedValueOnce(new Error('boom'))

      const failed = await post(update)
      const retried = await post(update)

      expect(failed.status).toBe(500)
      expect(releaseUpdate).toHaveBeenCalledWith(9)
      expect(retried.status).toBe(200)
      expect(handleMessage).toHaveBeenCalledTimes(2)
    })

    it('still returns 500 and logs when releasing the claim fails', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { post } = setup({
        handleMessage: async () => {
          throw new Error('boom')
        },
        releaseUpdate: async () => {
          throw new Error('connection refused')
        },
      })

      const response = await post(update)

      expect(response.status).toBe(500)
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('release update 9'),
        expect.any(Error),
      )
    })

    it('returns 500 without handling or releasing when the claim fails', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const { post, releaseUpdate, handleMessage } = setup({
        claimUpdate: async () => {
          throw new Error('connection refused')
        },
      })

      const response = await post(update)

      expect(response.status).toBe(500)
      expect(handleMessage).not.toHaveBeenCalled()
      expect(releaseUpdate).not.toHaveBeenCalled()
    })

    it.each([
      [
        'from a sender who is not allowlisted',
        { ...update.message, from: { id: 999, is_bot: false } },
      ],
      ['without text', { ...update.message, text: undefined }],
      ['in a private chat', { ...update.message, chat: { id: 555, type: 'private' } }],
    ])('does not claim a message %s', async (_, message) => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const { post, claimUpdate } = setup()

      const response = await post({ ...update, message })

      expect(response.status).toBe(200)
      expect(claimUpdate).not.toHaveBeenCalled()
    })

    it('does not claim a payload that is not a Telegram update', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const { post, claimUpdate } = setup()

      await post({ hello: 'world' })

      expect(claimUpdate).not.toHaveBeenCalled()
    })

    it('does not claim an update when the user lookup fails', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const { post, claimUpdate } = setup({
        findUser: async () => {
          throw new Error('connection refused')
        },
      })

      await post(update)

      expect(claimUpdate).not.toHaveBeenCalled()
    })
  })
})
