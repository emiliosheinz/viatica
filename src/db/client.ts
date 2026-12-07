import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from './schema.ts'

export function createDb(url: string) {
  const sql = postgres(url, { connect_timeout: 5 })
  const db = drizzle(sql, { schema })

  return {
    db,
    ping: async () => {
      await sql`select 1`
    },
    close: () => sql.end(),
  }
}

export type Database = ReturnType<typeof createDb>
