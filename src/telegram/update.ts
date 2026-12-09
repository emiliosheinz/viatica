import { z } from 'zod'

const messageSchema = z.object({
  message_id: z.number().int(),
  date: z.number().int(),
  chat: z.object({ id: z.number().int(), type: z.string() }),
  from: z.object({ id: z.number().int(), is_bot: z.boolean() }).optional(),
  text: z.string().optional(),
  reply_to_message: z.object({ message_id: z.number().int() }).optional(),
})

const updateSchema = z.object({
  update_id: z.number().int(),
  message: messageSchema.optional(),
  edited_message: messageSchema.optional(),
})

/** A text message from a person in a group chat, normalized from a Telegram update. */
export type TelegramMessage = {
  updateId: number
  kind: 'message' | 'edited'
  messageId: number
  chatId: number
  telegramUserId: number
  text: string
  sentAt: Date
  replyToMessageId?: number
}

/**
 * Normalizes a Telegram update. Returns null for updates the bot ignores: other update types,
 * non-text messages, bot or missing senders, and chats that are not groups. Throws when the
 * payload is not a Telegram update at all.
 */
export function parseUpdate(json: unknown): TelegramMessage | null {
  const update = updateSchema.parse(json)
  const kind = update.message ? 'message' : 'edited'
  const message = update.message ?? update.edited_message
  if (!message?.text || !message.from || message.from.is_bot) return null
  // message_id is only unique per chat, so private chats must not reach the expenses index.
  if (message.chat.type !== 'group' && message.chat.type !== 'supergroup') return null

  return {
    updateId: update.update_id,
    kind,
    messageId: message.message_id,
    chatId: message.chat.id,
    telegramUserId: message.from.id,
    text: message.text,
    sentAt: new Date(message.date * 1000),
    ...(message.reply_to_message && { replyToMessageId: message.reply_to_message.message_id }),
  }
}
