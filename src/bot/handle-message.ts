import { BUDGET_NOT_IN_REAIS, budgetSetReply, budgetStart } from '../budget/budgets.ts'
import { addExpenses, confirmExpenses, type ExpenseItem } from '../expenses/add-expenses.ts'
import { parseSimple } from '../expenses/parse-simple.ts'
import { HELP } from '../expenses/replies.ts'
import type { Classification } from '../llm/classify.ts'
import type { TelegramMessage } from '../telegram/update.ts'
import { localDay } from '../time/timezone.ts'

type AddExpensesDeps = Parameters<typeof addExpenses>[0]

type Deps = AddExpensesDeps & {
  classify: (input: { text: string; now: Date; timezone: string }) => Promise<Classification>
  getTimezone: () => Promise<string>
  setBudget: (input: {
    amount: string
    effectiveFrom: string
    userId: number
    telegramUserMessageId: number
  }) => Promise<{ monthlyAmount: string; effectiveFrom: string }>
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
    if (classification.intent === 'SET_BUDGET' && classification.budget) {
      await setBudget(deps, { userId: user.id, message, timezone, budget: classification.budget })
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
