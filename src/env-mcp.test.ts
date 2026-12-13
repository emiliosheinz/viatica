import { describe, expect, it } from 'vitest'
import { parseEnv } from './env.ts'

const valid = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  TELEGRAM_BOT_TOKEN: '123:abc',
  TELEGRAM_WEBHOOK_SECRET: 'webhook-secret_1',
  ANTHROPIC_API_KEY: 'sk-ant-test',
  GOOGLE_GENERATIVE_AI_API_KEY: 'gemini-test',
}
const token = 'a'.repeat(32)
const readonlyUrl = 'postgres://viatica_readonly:p@localhost:5432/db'

describe('parseEnv MCP variables', () => {
  it('leaves MCP off when neither is set', () => {
    const env = parseEnv(valid)
    expect(env.MCP_TOKEN).toBeUndefined()
    expect(env.MCP_DATABASE_URL).toBeUndefined()
  })

  it('reads both when set together', () => {
    const env = parseEnv({ ...valid, MCP_TOKEN: token, MCP_DATABASE_URL: readonlyUrl })
    expect(env.MCP_TOKEN).toBe(token)
    expect(env.MCP_DATABASE_URL).toBe(readonlyUrl)
  })

  it('throws naming MCP_DATABASE_URL when only the token is set', () => {
    expect(() => parseEnv({ ...valid, MCP_TOKEN: token })).toThrow(/MCP_DATABASE_URL/)
  })

  it('throws naming MCP_TOKEN when only the database url is set', () => {
    expect(() => parseEnv({ ...valid, MCP_DATABASE_URL: readonlyUrl })).toThrow(/MCP_TOKEN/)
  })

  it('rejects a token shorter than 32 characters', () => {
    expect(() => parseEnv({ ...valid, MCP_TOKEN: 'short', MCP_DATABASE_URL: readonlyUrl })).toThrow(
      /MCP_TOKEN/,
    )
  })
})
