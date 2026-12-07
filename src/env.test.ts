import { describe, expect, it } from 'vitest'
import { parseEnv } from './env.ts'

describe('parseEnv', () => {
  it('parses a valid env and defaults PORT', () => {
    expect(parseEnv({ DATABASE_URL: 'postgres://u:p@localhost:5432/db' })).toEqual({
      DATABASE_URL: 'postgres://u:p@localhost:5432/db',
      PORT: 3000,
    })
  })

  it('throws naming DATABASE_URL when it is missing', () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/)
  })

  it('rejects a non-postgres DATABASE_URL', () => {
    expect(() => parseEnv({ DATABASE_URL: 'mysql://localhost/db' })).toThrow(/DATABASE_URL/)
  })

  it('throws naming PORT when it is not a number', () => {
    expect(() => parseEnv({ DATABASE_URL: 'postgres://localhost/db', PORT: 'abc' })).toThrow(/PORT/)
  })
})
