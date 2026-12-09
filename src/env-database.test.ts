import { describe, expect, it } from 'vitest'
import { parseDatabaseEnv } from './env.ts'

describe('parseDatabaseEnv', () => {
  it('accepts an environment with only DATABASE_URL', () => {
    expect(parseDatabaseEnv({ DATABASE_URL: 'postgres://u:p@localhost:5432/db' })).toEqual({
      DATABASE_URL: 'postgres://u:p@localhost:5432/db',
    })
  })

  it('names DATABASE_URL when it is missing', () => {
    expect(() => parseDatabaseEnv({})).toThrow(/DATABASE_URL/)
  })
})
