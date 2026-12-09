import type { NewPendingRequest, PendingRequest } from '../db/pending-requests.ts'
import { addExpenses, confirmExpenses, type ExpenseItem } from '../expenses/add-expenses.ts'
import { parseCurrencyReply, parseSimple } from '../expenses/parse-simple.ts'
import { CURRENCY_QUESTION, HELP } from '../expenses/replies.ts'
import type { Classification } from '../llm/classify.ts'
import type { TelegramMessage } from '../telegram/update.ts'

type AddExpensesDeps = Parameters<typeof addExpenses>[0]

type Deps = AddExpensesDeps & {
  classify: (input: { text: string; now: Date; timezone: string }) => Promise<Classification>
  getTimezone: () => Promise<string>
  createPendingRequest: (row: NewPendingRequest) => Promise<void>
  findPendingRequest: (
    query: Pick<PendingRequest, 'telegramBotMessageId' | 'userId' | 'type'> & { at: Date },
  ) => Promise<PendingRequest | undefined>
  deletePendingRequest: (
    query: Pick<PendingRequest, 'telegramBotMessageId' | 'userId'>,
  ) => Promise<void>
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
