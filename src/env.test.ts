import { describe, expect, it } from 'vitest'
import { parseEnv } from './env.ts'

const valid = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  TELEGRAM_BOT_TOKEN: '123:abc',
  TELEGRAM_WEBHOOK_SECRET: 'webhook-secret_1',
  ANTHROPIC_API_KEY: 'sk-ant-test',
  GOOGLE_GENERATIVE_AI_API_KEY: 'gemini-test',
}

describe('parseEnv', () => {
  it('parses a valid env and defaults PORT', () => {
    expect(parseEnv(valid)).toEqual({
      DATABASE_URL: 'postgres://u:p@localhost:5432/db',
      PORT: 3000,
      TELEGRAM_BOT_TOKEN: '123:abc',
      TELEGRAM_WEBHOOK_SECRET: 'webhook-secret_1',
      ANTHROPIC_API_KEY: 'sk-ant-test',
      GOOGLE_GENERATIVE_AI_API_KEY: 'gemini-test',
    })
  })

  it('throws naming DATABASE_URL when it is missing', () => {
    expect(() => parseEnv({ TELEGRAM_BOT_TOKEN: '123:abc' })).toThrow(/DATABASE_URL/)
  })

  it('rejects a non-postgres DATABASE_URL', () => {
    expect(() => parseEnv({ ...valid, DATABASE_URL: 'mysql://localhost/db' })).toThrow(
      /DATABASE_URL/,
    )
  })

  it('throws naming PORT when it is not a number', () => {
    expect(() => parseEnv({ ...valid, PORT: 'abc' })).toThrow(/PORT/)
  })

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['blank', '   '],
  ])('throws naming TELEGRAM_BOT_TOKEN when it is %s', (_, token) => {
    expect(() => parseEnv({ ...valid, TELEGRAM_BOT_TOKEN: token })).toThrow(/TELEGRAM_BOT_TOKEN/)
  })

  it('trims whitespace around a pasted TELEGRAM_BOT_TOKEN', () => {
    expect(parseEnv({ ...valid, TELEGRAM_BOT_TOKEN: ' 123:abc\n' }).TELEGRAM_BOT_TOKEN).toBe(
      '123:abc',
    )
  })

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['longer than 256 characters', 'a'.repeat(257)],
    ['using characters Telegram rejects', 'secret!'],
  ])('throws naming TELEGRAM_WEBHOOK_SECRET when it is %s', (_, secret) => {
    expect(() => parseEnv({ ...valid, TELEGRAM_WEBHOOK_SECRET: secret })).toThrow(
      /TELEGRAM_WEBHOOK_SECRET/,
    )
  })

  it('accepts a 256-character TELEGRAM_WEBHOOK_SECRET and trims a pasted one', () => {
    const secret = 'a'.repeat(256)
    expect(
      parseEnv({ ...valid, TELEGRAM_WEBHOOK_SECRET: ` ${secret}\n` }).TELEGRAM_WEBHOOK_SECRET,
    ).toBe(secret)
  })

  it.each(['ANTHROPIC_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY'])(
    'throws naming %s when it is missing or blank',
    (name) => {
      expect(() => parseEnv({ ...valid, [name]: undefined })).toThrow(new RegExp(name))
      expect(() => parseEnv({ ...valid, [name]: '  ' })).toThrow(new RegExp(name))
    },
  )
})
