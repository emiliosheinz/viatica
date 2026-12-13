import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { serve } from '@hono/node-server'
import { createApp } from './app.ts'
import { createHandleMessage } from './bot/handle-message.ts'
import { budgetNotes } from './budget/alerts.ts'
import { confirmationBalance, getBalance, getMonthBalance } from './budget/daily-limit.ts'
import { claimBudgetAlert } from './db/budget-alerts.ts'
import { findNextBudget, getBudgetForMonth, listBudgets, setBudget } from './db/budgets.ts'
import { createDb } from './db/client.ts'
import { findRate, saveRates } from './db/exchange-rates.ts'
import {
  findExpensesByBotMessage,
  findExpensesByMessage,
  findLatestExpenses,
  findLiveExpensesByIds,
  findMonthExpenses,
  findMonthExpensesWithAuthor,
  insertExpenses,
  setBotMessageId,
  softDeleteExpenses,
  updateExpense,
} from './db/expenses.ts'
import {
  createPendingRequest,
  deletePendingRequest,
  expirePendingRequestsOfType,
  findAnyPendingRequest,
  findLatestPendingRequest,
  findPendingRequest,
  findPendingRequestsForMessage,
} from './db/pending-requests.ts'
import { getTimezone, setTimezone } from './db/settings.ts'
import { findSplitByMessage, getSplitForMonth, setSplit } from './db/splits.ts'
import { claimUpdate, releaseUpdate } from './db/updates.ts'
import { findUserByTelegramId, listUsers } from './db/users.ts'
import { parseEnv } from './env.ts'
import { getMonthSummary } from './expenses/summary.ts'
import { convertToBrl } from './fx/convert.ts'
import { fetchRates } from './fx/frankfurter.ts'
import { createClassifier } from './llm/classify.ts'
import { createMcp } from './mcp/server.ts'
import { createTelegramClient } from './telegram/client.ts'

const PRIMARY_MODEL = 'claude-haiku-5-5'
const FALLBACK_MODEL = 'gemini-3.5-flash-lite'
// ponytail: edits and deletes that are not replies pick from the author's expenses of the last 31 days, capped at this many (bounds the prompt); search the full history if older ones matter.
const RECENT_EXPENSE_LIMIT = 100
const RECENT_EXPENSE_WINDOW_MS = 31 * 24 * 60 * 60 * 1000
const LATEST_EXPENSES_SHOWN = 10

const env = parseEnv(process.env)
const database = createDb(env.DATABASE_URL)
const { db } = database
const telegram = createTelegramClient({ token: env.TELEGRAM_BOT_TOKEN })
const { classify } = createClassifier({
  primary: createAnthropic({ apiKey: env.ANTHROPIC_API_KEY })(PRIMARY_MODEL),
  fallback: createGoogleGenerativeAI({ apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY })(FALLBACK_MODEL),
})
const balanceDeps = {
  getTimezone: () => getTimezone(db),
  getBudgetForMonth: (monthStart: string) => getBudgetForMonth(db, monthStart),
  findMonthExpenses: (monthStart: string, monthEnd: string) =>
    findMonthExpenses(db, monthStart, monthEnd),
}
const handleMessage = createHandleMessage({
  classify,
  getTimezone: () => getTimezone(db),
  setTimezone: (timezone, userId) => setTimezone(db, timezone, userId),
  setBudget: (input) => setBudget(db, input),
  findNextBudget: (monthStart) => findNextBudget(db, monthStart),
  setSplit: (input) => setSplit(db, input),
  getSplitForMonth: (monthStart) => getSplitForMonth(db, monthStart),
  findSplitByMessage: (messageId) => findSplitByMessage(db, messageId),
  getMonthSummary: (now, month, filter) =>
    getMonthSummary(
      {
        getTimezone: () => getTimezone(db),
        findMonthExpensesWithAuthor: (start, end) => findMonthExpensesWithAuthor(db, start, end),
      },
      now,
      month,
      filter,
    ),
  findGroupLatestExpenses: () => findLatestExpenses(db, undefined, LATEST_EXPENSES_SHOWN),
  createPendingRequest: (row) => createPendingRequest(db, row),
  findPendingRequest: (query) => findPendingRequest(db, query),
  findAnyPendingRequest: (query) => findAnyPendingRequest(db, query),
  findLatestPendingRequest: (query) => findLatestPendingRequest(db, query),
  findPendingRequestsForMessage: (query) => findPendingRequestsForMessage(db, query),
  deletePendingRequest: (id) => deletePendingRequest(db, id),
  expirePendingRequestsOfType: (query) => expirePendingRequestsOfType(db, query),
  sendMessage: telegram.sendMessage,
  convert: (amount, currency, day) =>
    convertToBrl(
      {
        findRate: (rateCurrency, rateDay) => findRate(db, rateCurrency, rateDay),
        saveRates: (rows) => saveRates(db, rows),
        fetchRates: (date) => fetchRates(date),
      },
      amount,
      currency,
      day,
    ),
  insertExpenses: (rows) => insertExpenses(db, rows),
  findExpensesByMessage: (messageId) => findExpensesByMessage(db, messageId),
  setBotMessageId: (ids, botMessageId) => setBotMessageId(db, ids, botMessageId),
  findExpensesByBotMessage: (botMessageId) => findExpensesByBotMessage(db, botMessageId),
  updateExpense: (id, changes) => updateExpense(db, id, changes),
  softDeleteExpenses: (ids) => softDeleteExpenses(db, ids),
  findLatestExpenses: (userId) =>
    findLatestExpenses(
      db,
      userId,
      RECENT_EXPENSE_LIMIT,
      new Date(Date.now() - RECENT_EXPENSE_WINDOW_MS),
    ),
  findLiveExpensesByIds: (ids) => findLiveExpensesByIds(db, ids),
  listUsers: () => listUsers(db),
  balanceLines: (rows) => confirmationBalance(balanceDeps, rows, new Date()),
  getBalance: () => getBalance(balanceDeps, new Date()),
  getMonthBalance: (month) => getMonthBalance(balanceDeps, month),
  budgetNotes: (rows) =>
    budgetNotes(
      { ...balanceDeps, claimBudgetAlert: (monthStart) => claimBudgetAlert(db, monthStart) },
      rows,
      new Date(),
    ),
})
// The MCP tools read through the read-only role, so nothing they run can write.
const readonlyDatabase = env.MCP_DATABASE_URL ? createDb(env.MCP_DATABASE_URL) : undefined
const mcpServer =
  readonlyDatabase &&
  createMcp({
    now: () => new Date(),
    getTimezone: () => getTimezone(readonlyDatabase.db),
    listUsers: () => listUsers(readonlyDatabase.db),
    listBudgets: () => listBudgets(readonlyDatabase.db),
    getBudgetForMonth: (monthStart) => getBudgetForMonth(readonlyDatabase.db, monthStart),
    findMonthExpenses: (start, end) => findMonthExpenses(readonlyDatabase.db, start, end),
    findMonthExpensesWithAuthor: (start, end) =>
      findMonthExpensesWithAuthor(readonlyDatabase.db, start, end),
  })
const mcp =
  mcpServer && env.MCP_TOKEN ? { token: env.MCP_TOKEN, fetch: mcpServer.fetch } : undefined
const app = createApp({
  pingDb: database.ping,
  webhookSecret: env.TELEGRAM_WEBHOOK_SECRET,
  findUser: (telegramUserId) => findUserByTelegramId(database.db, telegramUserId),
  claimUpdate: (updateId) => claimUpdate(database.db, updateId),
  releaseUpdate: (updateId) => releaseUpdate(database.db, updateId),
  handleMessage,
  mcp,
})

const server = serve({ fetch: app.fetch, port: env.PORT }, ({ port }) => {
  console.log(`viatica listening on :${port}`)
})

let shuttingDown = false

function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  // Railway sends SIGKILL after its own grace period; exit before that even if a request hangs.
  setTimeout(() => process.exit(1), 10_000).unref()
  // Open MCP streams would keep server.close from calling back.
  mcpServer?.close().catch((error) => console.error('shutdown: failed to close MCP', error))
  server.close(() => {
    Promise.all([database.close(), readonlyDatabase?.close()])
      .catch((error) => console.error('shutdown: failed to close database', error))
      .finally(() => process.exit(0))
  })
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
