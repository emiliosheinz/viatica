import { describe, expect, it } from 'vitest'
import { parseEnv } from './env.ts'

const valid = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  TELEGRAM_BOT_TOKEN: '123:abc',
}

describe('parseEnv', () => {
  it('parses a valid env and defaults PORT', () => {
    expect(parseEnv(valid)).toEqual({
      DATABASE_URL: 'postgres://u:p@localhost:5432/db',
      PORT: 3000,
      TELEGRAM_BOT_TOKEN: '123:abc',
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
})
