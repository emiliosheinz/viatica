import { addExpenses, confirmExpenses, type ExpenseItem } from '../expenses/add-expenses.ts'
import { parseSimple } from '../expenses/parse-simple.ts'
import { HELP, TIMEZONE_NOT_RECOGNIZED, timezoneSetReply } from '../expenses/replies.ts'
import type { Classification } from '../llm/classify.ts'
import type { TelegramMessage } from '../telegram/update.ts'
import { resolveTimezone } from '../time/timezone.ts'

type AddExpensesDeps = Parameters<typeof addExpenses>[0]

type Deps = AddExpensesDeps & {
  classify: (input: { text: string; now: Date; timezone: string }) => Promise<Classification>
  getTimezone: () => Promise<string>
  setTimezone: (timezone: string, userId: number) => Promise<string>
}

/**
 * Routes one incoming message: stored rows are only re-confirmed, simple expenses are parsed locally,
 * anything else goes to the classifier. A classifier failure is logged and the message dropped; every
 * other error bubbles so the webhook answers 500 and Telegram redelivers.
 */
export function createHandleMessage(deps: Deps) {
  return async ({ user, message }: { user: { id: number }; message: TelegramMessage }) => {
    if (message.kind === 'edited') return

    const stored = await deps.findExpensesByMessage(message.messageId)
    if (stored.length > 0) {
      await confirmExpenses(deps, message, stored)
      return
    }

    const timezone = await deps.getTimezone()
    const simple = parseSimple(message.text)
    if (simple) {
      const item: ExpenseItem = { ...simple, date: null }
      await addExpenses(deps, { userId: user.id, message, items: [item], timezone })
      return
    }

    let classification: Classification
    try {
      classification = await deps.classify({ text: message.text, now: new Date(), timezone })
    } catch (error) {
      const reason = error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error'
      console.error(`handle-message: classify failed (${reason})`)
      return
    }

    if (classification.intent === 'HELP') {
      await deps.sendMessage({
        chatId: message.chatId,
        text: HELP,
        replyToMessageId: message.messageId,
      })
      return
    }
    if (classification.intent === 'SET_TIMEZONE' && classification.timezone) {
      await setTimezone(deps, { userId: user.id, message, timezone: classification.timezone })
      return
    }
    if (classification.intent !== 'ADD_EXPENSE' || classification.items.length === 0) return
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
