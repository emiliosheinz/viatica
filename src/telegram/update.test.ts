import { describe, expect, it } from 'vitest'
import { parseUpdate } from './update.ts'

const groupMessage = {
  message_id: 42,
  date: 1_765_000_000,
  chat: { id: -100123, type: 'supergroup' },
  from: { id: 555, is_bot: false, first_name: 'Ana' },
  text: 'spent 15 reais on lunch',
}

describe('parseUpdate', () => {
  it('normalizes a group text message', () => {
    expect(parseUpdate({ update_id: 9, message: groupMessage })).toStrictEqual({
      updateId: 9,
      kind: 'message',
      messageId: 42,
      chatId: -100123,
      telegramUserId: 555,
      text: 'spent 15 reais on lunch',
      sentAt: new Date('2025-12-06T05:46:40.000Z'),
    })
  })

  it('accepts a basic group chat', () => {
    const message = { ...groupMessage, chat: { id: -4567, type: 'group' } }

    expect(parseUpdate({ update_id: 9, message })?.chatId).toBe(-4567)
  })

  it('marks an edited message with its original message id', () => {
    const edited = { ...groupMessage, text: 'spent 20 reais on lunch', edit_date: 1_765_000_100 }

    expect(parseUpdate({ update_id: 10, edited_message: edited })).toMatchObject({
      updateId: 10,
      kind: 'edited',
      messageId: 42,
      text: 'spent 20 reais on lunch',
    })
  })

  it('exposes the id of the message being replied to', () => {
    const reply = { ...groupMessage, reply_to_message: { ...groupMessage, message_id: 7 } }

    expect(parseUpdate({ update_id: 9, message: reply })?.replyToMessageId).toBe(7)
  })

  it.each([
    ['a photo without text', { update_id: 9, message: { ...groupMessage, text: undefined } }],
    ['a bot sender', { update_id: 9, message: { ...groupMessage, from: { id: 1, is_bot: true } } }],
    ['a message without a sender', { update_id: 9, message: { ...groupMessage, from: undefined } }],
    [
      'a private chat',
      { update_id: 9, message: { ...groupMessage, chat: { id: 555, type: 'private' } } },
    ],
    [
      'a channel chat',
      { update_id: 9, message: { ...groupMessage, chat: { id: -100, type: 'channel' } } },
    ],
    [
      'a channel post',
      { update_id: 9, channel_post: { ...groupMessage, chat: { id: -100, type: 'channel' } } },
    ],
    ['a callback query', { update_id: 9, callback_query: { id: 'abc', data: 'x' } }],
  ])('returns null for %s', (_, update) => {
    expect(parseUpdate(update)).toBeNull()
  })

  it.each([
    ['a non-object', 'hello'],
    ['an update without update_id', { message: groupMessage }],
    ['a message with a malformed chat', { update_id: 9, message: { ...groupMessage, chat: 1 } }],
  ])('throws for %s', (_, json) => {
    expect(() => parseUpdate(json)).toThrow()
  })
})
