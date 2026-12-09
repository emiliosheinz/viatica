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
  return parse(envSchema, source)
}

/** Parses only DATABASE_URL, for jobs that run without the bot's secrets. */
export function parseDatabaseEnv(source: Record<string, string | undefined>) {
  return parse(envSchema.pick({ DATABASE_URL: true }), source)
}
