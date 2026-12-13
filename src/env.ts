import { z } from 'zod'

const envSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  PORT: z.coerce.number().int().positive().default(3000),
  TELEGRAM_BOT_TOKEN: z.string().trim().min(1),
  // Telegram's setWebhook secret_token charset; it echoes the value in every webhook request.
  TELEGRAM_WEBHOOK_SECRET: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{1,256}$/, '1-256 characters of A-Z, a-z, 0-9, _ and -'),
  ANTHROPIC_API_KEY: z.string().trim().min(1),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().trim().min(1),
  // The MCP endpoint is off unless both are set; its tools read through the read-only role.
  MCP_TOKEN: z.string().trim().min(32).optional(),
  MCP_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
})

const appEnvSchema = envSchema.superRefine((env, ctx) => {
  if (Boolean(env.MCP_TOKEN) === Boolean(env.MCP_DATABASE_URL)) return
  const missing = env.MCP_TOKEN ? 'MCP_DATABASE_URL' : 'MCP_TOKEN'
  ctx.addIssue({
    code: 'custom',
    path: [missing],
    message: 'MCP_TOKEN and MCP_DATABASE_URL must be set together',
  })
})

export type Env = z.infer<typeof envSchema>

function parse<T>(schema: z.ZodType<T>, source: Record<string, string | undefined>): T {
  const result = schema.safeParse(source)
  if (result.success) return result.data
  const issues = result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
  throw new Error(`Invalid environment:\n  ${issues.join('\n  ')}`)
}

/** Parses and validates process env. Throws naming every invalid variable. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  return parse(appEnvSchema, source)
}

/** Parses only DATABASE_URL, for jobs that run without the bot's secrets. */
export function parseDatabaseEnv(source: Record<string, string | undefined>) {
  return parse(envSchema.pick({ DATABASE_URL: true }), source)
}
