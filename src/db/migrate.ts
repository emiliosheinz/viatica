import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import { parseEnv } from '../env.ts'

const migrationsFolder = new URL('../../drizzle', import.meta.url).pathname

/** Applies pending migrations from ./drizzle. Safe to run repeatedly. */
export async function runMigrations(url: string) {
  const sql = postgres(url, { max: 1, connect_timeout: 5, onnotice: () => {} })
  try {
    await migrate(drizzle(sql), { migrationsFolder })
  } finally {
    await sql.end()
  }
}

if (import.meta.main) {
  const env = parseEnv(process.env)
  await runMigrations(env.DATABASE_URL)
  console.log('migrations applied')
}
