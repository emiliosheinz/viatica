import type { Database } from './client.ts'
import { budgetAlerts } from './schema.ts'

/** Records that `month`'s ('YYYY-MM-01') 80% alert was sent; true only for the first claim. */
export async function claimBudgetAlert(db: Database['db'], month: string) {
  const claimed = await db
    .insert(budgetAlerts)
    .values({ month })
    .onConflictDoNothing()
    .returning({ month: budgetAlerts.month })
  return claimed.length > 0
}
