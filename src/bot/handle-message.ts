import { BUDGET_NOT_IN_REAIS, budgetSetReply, budgetStart } from '../budget/budgets.ts'
import { type Balance, balanceReply } from '../budget/daily-limit.ts'
import type { NewPendingRequest, PendingRequest } from '../db/pending-requests.ts'
import { addExpenses, confirmExpenses, type ExpenseItem } from '../expenses/add-expenses.ts'
import { parseCurrencyReply, parseSimple } from '../expenses/parse-simple.ts'
import {
  CURRENCY_QUESTION,
  HELP,
  TIMEZONE_NOT_RECOGNIZED,
  timezoneSetReply,
} from '../expenses/replies.ts'
import { type MonthSummary, summaryReply } from '../expenses/summary.ts'
import type { Classification } from '../llm/classify.ts'
import type { TelegramMessage } from '../telegram/update.ts'
import { localDay, resolveTimezone } from '../time/timezone.ts'

type AddExpensesDeps = Parameters<typeof addExpenses>[0]

type Deps = AddExpensesDeps & {
  classify: (input: { text: string; now: Date; timezone: string }) => Promise<Classification>
  getTimezone: () => Promise<string>
  setTimezone: (timezone: string, userId: number) => Promise<string>
  /** Optional: a summary request is ignored while it is not wired. */
  getMonthSummary?: (now: Date) => Promise<MonthSummary>
  setBudget: (input: {
    amount: string
    effectiveFrom: string
    userId: number
    telegramUserMessageId: number
  }) => Promise<{ monthlyAmount: string; effectiveFrom: string }>
  createPendingRequest: (row: NewPendingRequest) => Promise<void>
  findPendingRequest: (
    query: Pick<PendingRequest, 'telegramBotMessageId' | 'userId' | 'type'> & { at: Date },
  ) => Promise<PendingRequest | undefined>
  deletePendingRequest: (
    query: Pick<PendingRequest, 'telegramBotMessageId' | 'userId'>,
  ) => Promise<void>
  /** Today's and the month's balance; null when the month has no budget. Unwired, GET_BALANCE is ignored. */
  getBalance?: () => Promise<Balance | null>
}

type ClockedDeps = Deps & { now: () => Date }

const PENDING_REQUEST_TTL_MS = 10 * 60 * 1000

/**
 * Routes one incoming message: stored rows are only re-confirmed, a reply naming a currency answers the
 * bot's currency question, simple expenses are parsed locally, anything else goes to the classifier.
 * A classifier failure is logged and the message dropped; every other error bubbles so the webhook
 * answers 500 and Telegram redelivers.
 */
export function createHandleMessage({
  now = () => new Date(),
  ...rest
}: Deps & {
  /** The server clock; tests pass a fixed one. */
  now?: () => Date
}) {
  const deps = { ...rest, now }
  return async ({ user, message }: { user: { id: number }; message: TelegramMessage }) => {
    if (message.kind === 'edited') return

    const stored = await deps.findExpensesByMessage(message.messageId)
    if (stored.length > 0) {
      await confirmExpenses(deps, message, stored)
      // An answer that completed an expense may have crashed before closing its question.
      if (message.replyToMessageId !== undefined && parseCurrencyReply(message.text)) {
        await deps.deletePendingRequest({
          telegramBotMessageId: message.replyToMessageId,
          userId: user.id,
        })
      }
      return
    }

    const timezone = await deps.getTimezone()
    if (await answerCurrencyQuestion(deps, { userId: user.id, message, timezone })) return

    const simple = parseSimple(message.text)
    if (simple) {
      const item: ExpenseItem = { ...simple, date: null }
      await addExpenses(deps, { userId: user.id, message, items: [item], timezone })
      return
    }

    const classification = await classifyOrLog(deps, message.text, timezone)
    if (!classification) return

    if (classification.intent === 'HELP') {
      await deps.sendMessage({
        chatId: message.chatId,
        text: HELP,
        replyToMessageId: message.messageId,
      })
      return
    }
    if (classification.intent === 'GET_BALANCE' && deps.getBalance) {
      await deps.sendMessage({
        chatId: message.chatId,
        text: balanceReply(await deps.getBalance()),
        replyToMessageId: message.messageId,
      })
      return
    }
    if (classification.intent === 'GET_SUMMARY' && deps.getMonthSummary) {
      await deps.sendMessage({
        chatId: message.chatId,
        text: summaryReply(await deps.getMonthSummary(message.sentAt)),
        replyToMessageId: message.messageId,
      })
      return
    }
    if (classification.intent === 'SET_TIMEZONE' && classification.timezone) {
      await setTimezone(deps, { userId: user.id, message, timezone: classification.timezone })
      return
    }
    if (classification.intent === 'SET_BUDGET' && classification.budget) {
      await setBudget(deps, { userId: user.id, message, timezone, budget: classification.budget })
      return
    }
    if (classification.intent !== 'ADD_EXPENSE' || classification.items.length === 0) return
    if (classification.items.some((item) => item.currency === null)) {
      await askCurrency(deps, { userId: user.id, message })
      return
    }
    await addExpenses(deps, {
      userId: user.id,
      message,
      items: classification.items,
      timezone,
    })
  }
}

/** Changes the group's timezone when the name is a known IANA zone; otherwise asks for a city. */
async function setTimezone(
  deps: Deps,
  input: { userId: number; message: TelegramMessage; timezone: string },
) {
  const { userId, message, timezone } = input
  const reply = (text: string) =>
    deps.sendMessage({ chatId: message.chatId, text, replyToMessageId: message.messageId })
  let resolved: string
  try {
    resolved = resolveTimezone(timezone)
  } catch {
    await reply(TIMEZONE_NOT_RECOGNIZED)
    return
  }
  const stored = await deps.setTimezone(resolved, userId)
  await reply(timezoneSetReply(stored, message.sentAt))
}

/** Saves a BRL budget from the month the message names (see budgetStart) and confirms it. */
async function setBudget(
  deps: Deps,
  input: {
    userId: number
    message: TelegramMessage
    timezone: string
    budget: NonNullable<Classification['budget']>
  },
) {
  const { userId, message, timezone, budget } = input
  const reply = (text: string) =>
    deps.sendMessage({ chatId: message.chatId, text, replyToMessageId: message.messageId })
  // A budget with no currency is in reais, the couple's base currency.
  if (budget.currency !== null && budget.currency !== 'BRL') {
    await reply(BUDGET_NOT_IN_REAIS)
    return
  }
  const stored = await deps.setBudget({
    amount: budget.amount.toFixed(2),
    effectiveFrom: budgetStart(localDay(message.sentAt, timezone), budget.month, budget.year),
    userId,
    telegramUserMessageId: message.messageId,
  })
  // A redelivery confirms what the first delivery stored, even if the model now reads it differently.
  await reply(budgetSetReply(stored.monthlyAmount, stored.effectiveFrom))
}

async function classifyOrLog(deps: ClockedDeps, text: string, timezone: string, now = deps.now()) {
  try {
    return await deps.classify({ text, now, timezone })
  } catch (error) {
    const reason = error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error'
    console.error(`handle-message: classify failed (${reason})`)
    return undefined
  }
}

/** Saves nothing yet: asks once for the currency of every item missing one and waits for the reply. */
async function askCurrency(deps: ClockedDeps, input: { userId: number; message: TelegramMessage }) {
  const { userId, message } = input
  const { messageId } = await deps.sendMessage({
    chatId: message.chatId,
    text: CURRENCY_QUESTION,
    replyToMessageId: message.messageId,
  })
  await deps.createPendingRequest({
    userId,
    type: 'currency',
    originalMessage: message.text,
    telegramBotMessageId: messageId,
    originalSentAt: message.sentAt,
    // A redelivery handled after the window would ask a question that is already closed, so the
    // window starts when the question is asked, not when the expense was sent.
    expiresAt: new Date(
      Math.max(message.sentAt.getTime(), deps.now().getTime()) + PENDING_REQUEST_TTL_MS,
    ),
  })
}

/**
 * Completes the expense of an open currency question when the message is its author's in-time reply
 * naming one currency. The expense is keyed by the reply, so a redelivered reply is only re-confirmed,
 * but dated by the original message. Returns false when the message is not such a reply and must be
 * handled as a new message.
 */
async function answerCurrencyQuestion(
  deps: ClockedDeps,
  input: { userId: number; message: TelegramMessage; timezone: string },
) {
  const { userId, message, timezone } = input
  if (message.replyToMessageId === undefined) return false
  const currency = parseCurrencyReply(message.text)
  if (!currency) return false
  const request = await deps.findPendingRequest({
    telegramBotMessageId: message.replyToMessageId,
    userId,
    type: 'currency',
    at: message.sentAt,
  })
  if (!request) return false

  const { originalSentAt } = request
  // The request stays open when the classifier is down, so another reply can still complete it.
  const classification = await classifyOrLog(
    deps,
    request.originalMessage,
    timezone,
    originalSentAt,
  )
  if (!classification) return true
  if (classification.intent === 'ADD_EXPENSE') {
    const items = classification.items.map((item) => ({
      ...item,
      currency: item.currency ?? currency,
    }))
    await addExpenses(deps, {
      userId,
      message: { ...message, sentAt: originalSentAt },
      items,
      timezone,
    })
  }
  await deps.deletePendingRequest({ telegramBotMessageId: message.replyToMessageId, userId })
  return true
}
