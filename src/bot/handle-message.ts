import { BUDGET_NOT_IN_REAIS, budgetSetReply, budgetStart } from '../budget/budgets.ts'
import { type Balance, balanceReply } from '../budget/daily-limit.ts'
import type { NewPendingRequest, PendingRequest } from '../db/pending-requests.ts'
import {
  addExpenses,
  confirmExpenses,
  type ExpenseItem,
  hasUnclearPeriod,
} from '../expenses/add-expenses.ts'
import { parseCurrencyReply, parseDatesReply, parseSimple } from '../expenses/parse-simple.ts'
import {
  CURRENCY_QUESTION,
  DATES_QUESTION,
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
 * Routes one incoming message: stored rows are only re-confirmed, a reply naming a currency or dates answers the
 * bot's currency or dates question, simple expenses are parsed locally, anything else goes to the classifier.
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
      const answered = answeredType(message.text, message.sentAt)
      if (message.replyToMessageId !== undefined && answered) {
        const question = { telegramBotMessageId: message.replyToMessageId, userId: user.id }
        // Only a question of the kind the reply answers; a dated expense replying to a currency
        // question was stored as its own expense and leaves that question open.
        if (await deps.findPendingRequest({ ...question, type: answered, at: message.sentAt })) {
          await deps.deletePendingRequest(question)
        }
      }
      return
    }

    const timezone = await deps.getTimezone()
    if (await answerCurrencyQuestion(deps, { userId: user.id, message, timezone })) return
    if (await answerDatesQuestion(deps, { userId: user.id, message, timezone })) return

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
      await ask(deps, { userId: user.id, message, type: 'currency', text: CURRENCY_QUESTION })
      return
    }
    if (classification.items.some(hasUnclearPeriod)) {
      await ask(deps, { userId: user.id, message, type: 'dates', text: DATES_QUESTION })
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

/** The kind of question a reply answers, judged by its text alone; the day only decides parseability. */
function answeredType(text: string, sentAt: Date): PendingRequest['type'] | undefined {
  if (parseCurrencyReply(text)) return 'currency'
  if (parseDatesReply(text, sentAt.toISOString().slice(0, 10))) return 'dates'
  return undefined
}

// The currency of a currency answer, appended to the original text when the dates are asked next.
const NOTED_CURRENCY = / \(([A-Z]{3})\)$/

/** Saves nothing yet: asks once for what the message lacks (currency or dates) and waits for the reply. */
async function ask(
  deps: ClockedDeps,
  input: {
    userId: number
    message: TelegramMessage
    type: PendingRequest['type']
    text: string
    /** What the request re-classifies when answered; the message's own text and time by default. */
    original?: { message: string; sentAt: Date }
  },
) {
  const { userId, message, type, text, original } = input
  const { messageId } = await deps.sendMessage({
    chatId: message.chatId,
    text,
    replyToMessageId: message.messageId,
  })
  await deps.createPendingRequest({
    userId,
    type,
    originalMessage: original?.message ?? message.text,
    telegramBotMessageId: messageId,
    originalSentAt: original?.sentAt ?? message.sentAt,
    // A redelivery handled after the window would ask a question that is already closed, so the
    // window starts when the question is asked, not when the expense was sent.
    expiresAt: new Date(
      Math.max(message.sentAt.getTime(), deps.now().getTime()) + PENDING_REQUEST_TTL_MS,
    ),
  })
}

/** Completes the expense of an open currency question when the message is its author's in-time reply naming one currency. */
async function answerCurrencyQuestion(
  deps: ClockedDeps,
  input: { userId: number; message: TelegramMessage; timezone: string },
) {
  const currency = parseCurrencyReply(input.message.text)
  if (!currency) return false
  return completeQuestion(deps, {
    ...input,
    type: 'currency',
    followUp: currency,
    fill: () => (items) => items.map((item) => ({ ...item, currency: item.currency ?? currency })),
  })
}

/**
 * Completes the expense of an open dates question when the message is its author's in-time reply
 * naming a period. The dates go to every vague or invalid-period item, or to every item without stated
 * usage when the original message is no longer read that way.
 */
async function answerDatesQuestion(
  deps: ClockedDeps,
  input: { userId: number; message: TelegramMessage; timezone: string },
) {
  const { message, timezone } = input
  if (!parseDatesReply(message.text, localDay(message.sentAt, timezone))) return false
  return completeQuestion(deps, {
    ...input,
    type: 'dates',
    fill: (request) => {
      const period = parseDatesReply(message.text, localDay(request.originalSentAt, timezone))
      if (!period) return undefined
      return (items) => {
        const anyUnclear = items.some(hasUnclearPeriod)
        const noted = NOTED_CURRENCY.exec(request.originalMessage)?.[1] ?? null
        return items.map((item) => {
          const dated = (anyUnclear ? hasUnclearPeriod(item) : !item.usageStart)
            ? { ...item, ...period, periodVague: false }
            : item
          return { ...dated, currency: dated.currency ?? noted }
        })
      }
    },
  })
}

/**
 * Finishes an open question for a reply: re-classifies the original message, fills what it lacked
 * with `fill`'s answer, saves it and closes the question. The expense is keyed by the reply, so a
 * redelivered reply is only re-confirmed, but dated by the original message. `fill` returns undefined
 * when the reply does not answer the request. Returns false when the message is not an in-time reply
 * of its author to a question of `type`, so it is handled as a new message.
 */
async function completeQuestion(
  deps: ClockedDeps,
  input: {
    userId: number
    message: TelegramMessage
    timezone: string
    type: PendingRequest['type']
    /** A currency answer that leaves a period unclear asks for the dates instead of saving; the ISO code is added to the original text. */
    followUp?: string
    fill: (request: PendingRequest) => ((items: ExpenseItem[]) => ExpenseItem[]) | undefined
  },
) {
  const { userId, message, timezone, type, fill, followUp } = input
  if (message.replyToMessageId === undefined) return false
  const request = await deps.findPendingRequest({
    telegramBotMessageId: message.replyToMessageId,
    userId,
    type,
    at: message.sentAt,
  })
  if (!request) return false
  const complete = fill(request)
  if (!complete) return false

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
    const items = complete(classification.items)
    if (items.some((item) => item.currency === null)) {
      // The re-classified text lost the currency; ask again rather than drop the expense.
      await ask(deps, {
        userId,
        message,
        type: 'currency',
        text: CURRENCY_QUESTION,
        original: { message: request.originalMessage, sentAt: originalSentAt },
      })
    } else if (followUp && items.some(hasUnclearPeriod)) {
      await ask(deps, {
        userId,
        message,
        type: 'dates',
        text: DATES_QUESTION,
        original: { message: `${request.originalMessage} (${followUp})`, sentAt: originalSentAt },
      })
    } else {
      await addExpenses(deps, {
        userId,
        message: { ...message, sentAt: originalSentAt },
        items,
        timezone,
      })
    }
  }
  await deps.deletePendingRequest({ telegramBotMessageId: message.replyToMessageId, userId })
  return true
}
