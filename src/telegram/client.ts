import { z } from 'zod'

const sentMessageSchema = z.object({
  ok: z.literal(true),
  result: z.object({ message_id: z.number().int() }),
})

const failureSchema = z.object({ ok: z.literal(false), description: z.string().optional() })

// One budget for the whole call, retry included, so the webhook stays inside its time limit.
const SEND_TIMEOUT_MS = 5000
const RETRY_DELAY_MS = 300

type Options = {
  token: string
  fetch?: typeof globalThis.fetch
}

type SendMessageInput = {
  chatId: number
  text: string
  replyToMessageId?: number
}

/** Telegram Bot API client. Thrown error messages never contain the bot token. */
export function createTelegramClient({ token, fetch = globalThis.fetch }: Options) {
  const redact = (text: string) =>
    text.replaceAll(token, '[redacted]').replaceAll(encodeURIComponent(token), '[redacted]')

  return {
    /** Sends a text message, as a reply when replyToMessageId is given, and returns its id. */
    async sendMessage({ chatId, text, replyToMessageId }: SendMessageInput) {
      const body = {
        chat_id: chatId,
        text,
        ...(replyToMessageId !== undefined && {
          // The user may delete their message before the bot answers; send the reply anyway.
          reply_parameters: { message_id: replyToMessageId, allow_sending_without_reply: true },
        }),
      }

      let status: number
      let responseText: string
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS)
      const post = () =>
        fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        })
      try {
        let response: Response
        try {
          response = await post()
        } catch (error) {
          // Retry only when no response came back (e.g. connection reset). After any HTTP response
          // or the timeout abort the message may already be delivered, and a retry would post it twice.
          if (controller.signal.aborted) throw error
          console.error(
            `telegram sendMessage: ${redact(error instanceof Error ? error.message : String(error))}; retrying once`,
          )
          await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS))
          response = await post()
        }
        status = response.status
        responseText = await response.text()
      } catch (error) {
        // No `cause`: the original error can carry the request URL, which holds the token.
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(`Telegram sendMessage request failed: ${redact(message)}`)
      } finally {
        clearTimeout(timer)
      }

      const json = parseJson(responseText)
      const sent = sentMessageSchema.safeParse(json)
      if (sent.success) return { messageId: sent.data.result.message_id }

      const failure = failureSchema.safeParse(json)
      const description = failure.data?.description ? `: ${failure.data.description}` : ''
      throw new Error(redact(`Telegram sendMessage failed (HTTP ${status})${description}`))
    },
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
