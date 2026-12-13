import { z } from 'zod'
import {
  BUDGET_NOT_IN_REAIS,
  BUDGET_NOT_POSITIVE,
  budgetMonthClosedReply,
  budgetSetReply,
  budgetStart,
  monthLabel,
} from '../budget/budgets.ts'
import {
  type Balance,
  balanceReply,
  type MonthBalance,
  monthBalanceReply,
} from '../budget/daily-limit.ts'
import type { ExpenseChanges, StoredExpense } from '../db/expenses.ts'
import type { NewPendingRequest, PendingRequest } from '../db/pending-requests.ts'
import type { Share, Split } from '../db/splits.ts'
import {
  addExpenses,
  confirmationText,
  confirmExpenses,
  type ExpenseItem,
  flightNeeds,
  hasUnclearPeriod,
  statedUsage,
} from '../expenses/add-expenses.ts'
import {
  applyExpenseEdit,
  changesFromItem,
  type EditChanges,
  editedFields,
  isClosedMonth,
  isUnchanged,
  payerOf,
} from '../expenses/edit.ts'
import {
  impossibleDate,
  parseCurrencyReply,
  parseDatesReply,
  parseSimple,
  parseStayReply,
  parseYesNo,
  statedDateRange,
} from '../expenses/parse-simple.ts'
import {
  AMOUNT_MISSING,
  AMOUNT_NEGATIVE,
  AMOUNT_NOT_POSITIVE,
  CURRENCY_NOT_UNDERSTOOD,
  chooseExpenseQuestion,
  chooseOutOfRange,
  currencyQuestion,
  DATES_NOT_UNDERSTOOD,
  DATES_QUESTION,
  DELETE_ANSWER_UNCLEAR,
  deletedLine,
  deleteQuestion,
  EDIT_NOT_APPLIED,
  EDITED_NO_EXPENSE,
  EXPENSE_DELETED,
  EXPENSE_KEPT,
  EXPENSE_MONTH_CLOSED,
  EXPENSE_NOT_FOUND,
  editCountChanged,
  FLIGHT_NOT_UNDERSTOOD,
  FLIGHT_QUESTION,
  HELP,
  latestExpensesReply,
  NEW_EXPENSE_MONTH_CLOSED,
  NOT_UNDERSTOOD,
  QUESTION_EXPIRED,
  REQUEST_EXPIRED,
  STAY_NOT_UNDERSTOOD,
  STAY_QUESTION,
  TIMEZONE_NOT_RECOGNIZED,
  timezoneReply,
  timezoneSetReply,
} from '../expenses/replies.ts'
import {
  otherName,
  resolveSplit,
  splitMissingReply,
  splitMonthClosedReply,
  splitReply,
  splitSetReply,
  splitSumReply,
  whoPaysReply,
  whoQuestion,
} from '../expenses/split.ts'
import {
  filteredSummaryReply,
  type MonthSummary,
  type SummaryFilter,
  summaryReply,
} from '../expenses/summary.ts'
import { type Classification, editChangesSchema, type RecentExpense } from '../llm/classify.ts'
import type { TelegramMessage } from '../telegram/update.ts'
import { localDay, monthOf, resolveTimezone } from '../time/timezone.ts'

type AddExpensesDeps = Parameters<typeof addExpenses>[0]

type Deps = AddExpensesDeps & {
  classify: (input: {
    text: string
    now: Date
    timezone: string
    linkedExpense?: { amount: string; currency: string; category: string; description: string }
    recentExpenses?: RecentExpense[]
    users?: string[]
  }) => Promise<Classification>
  getTimezone: () => Promise<string>
  setTimezone: (timezone: string, userId: number) => Promise<string>
  /** The summary of `month` ('YYYY-MM'), by default the month at `now`. Unwired, summary requests are ignored. */
  getMonthSummary?: (now: Date, month?: string, filter?: SummaryFilter) => Promise<MonthSummary>
  /** The group's latest live expenses, newest first. Unwired, a request for them is ignored. */
  findGroupLatestExpenses?: () => Promise<StoredExpense[]>
  setBudget: (input: {
    amount: string
    effectiveFrom: string
    userId: number
    telegramUserMessageId: number
  }) => Promise<{ monthlyAmount: string; effectiveFrom: string }>
  /** The earliest budget effective after `monthStart` ('YYYY-MM-01'), null when none. Unwired, the confirmation does not mention one. */
  findNextBudget?: (
    monthStart: string,
  ) => Promise<{ monthlyAmount: string; effectiveFrom: string } | null>
  /** Stores a split and returns it as stored, the first one on a redelivery. Unwired, SET_SPLIT is ignored. */
  setSplit?: (input: {
    shares: Share[]
    effectiveFrom: string
    userId: number
    telegramUserMessageId: number
  }) => Promise<Split>
  /** The split of the month starting on `monthStart` ('YYYY-MM-01'), null when none. Unwired, GET_SPLIT and WHO_PAYS are ignored. */
  getSplitForMonth?: (monthStart: string) => Promise<Split | null>
  /** The split a message stored, null when none. Unwired, a redelivered split message is classified again. */
  findSplitByMessage?: (telegramUserMessageId: number) => Promise<Split | null>
  createPendingRequest: (row: NewPendingRequest) => Promise<void>
  findPendingRequest: (
    query: Pick<PendingRequest, 'telegramBotMessageId' | 'userId' | 'type'> & { at: Date },
  ) => Promise<PendingRequest | undefined>
  /** Unwired, a plain 'sim', 'não' or number does not answer a question; only a reply to it does. Omitting the type finds the latest of any type. */
  findLatestPendingRequest?: (
    query: Pick<PendingRequest, 'userId'> & Partial<Pick<PendingRequest, 'type'>> & { at: Date },
  ) => Promise<PendingRequest | undefined>
  /** Expires the author's open requests of a type. Unwired, older delete questions stay answerable by reply. */
  expirePendingRequestsOfType?: (
    query: Pick<PendingRequest, 'userId' | 'type'> & { at: Date },
  ) => Promise<void>
  deletePendingRequest: (
    query: Pick<PendingRequest, 'telegramBotMessageId' | 'userId'>,
  ) => Promise<void>
  /** The author's open currency or dates questions asked about the message sent at `originalSentAt`. Unwired, editing a message that created no expense is ignored. */
  findPendingRequestsForMessage?: (
    query: Pick<PendingRequest, 'userId' | 'originalSentAt'> & { at: Date },
  ) => Promise<PendingRequest[]>
  /** The user's request of any type a bot message asked, expired or not. Unwired, a late reply is handled as a new message. */
  findAnyPendingRequest?: (
    query: Pick<PendingRequest, 'telegramBotMessageId' | 'userId'>,
  ) => Promise<PendingRequest | undefined>
  /** Today's and the month's balance; null when the month has no budget. Unwired, GET_BALANCE is ignored. */
  getBalance?: () => Promise<Balance | null>
  /** A whole month's balance; null when it has no budget. Unwired, another month's balance is declined. */
  getMonthBalance?: (month: string) => Promise<MonthBalance | null>
  /** Live expenses a bot message confirmed. Unwired (or without updateExpense), replies never edit. */
  findExpensesByBotMessage?: (telegramBotMessageId: number) => Promise<StoredExpense[]>
  updateExpense?: (id: number, changes: ExpenseChanges) => Promise<StoredExpense | undefined>
  /** Unwired, delete requests are ignored. */
  softDeleteExpenses?: (ids: number[]) => Promise<void>
  /** The author's latest live expenses, newest first. Unwired, edits and deletes need a reply to a confirmation. */
  findLatestExpenses?: (userId: number) => Promise<StoredExpense[]>
  findLiveExpensesByIds?: (ids: number[]) => Promise<StoredExpense[]>
}

type ClockedDeps = Deps & { now: () => Date }

const PENDING_REQUEST_TTL_MS = 10 * 60 * 1000
/** How long after being asked a plain (non-reply) answer still counts for a question. */
const PLAIN_ANSWER_WINDOW_MS = 2 * 60 * 1000

/**
 * The author's latest open request when it is of this type and was asked within the plain-answer
 * window of the message; a plain answer never reaches past another request or a stale question.
 */
async function findPlainAnswerTarget(
  deps: ClockedDeps,
  input: { userId: number; message: TelegramMessage; type: PendingRequest['type'] },
) {
  const { userId, message, type } = input
  const latest = await deps.findLatestPendingRequest?.({ userId, at: message.sentAt })
  if (latest?.type !== type) return undefined
  if (message.sentAt.getTime() - latest.createdAt.getTime() > PLAIN_ANSWER_WINDOW_MS)
    return undefined
  return latest
}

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
    if (message.kind === 'edited') {
      await applyEditedMessage(deps, message, user.id)
      return
    }

    const stored = await deps.findExpensesByMessage(message.messageId)
    if (stored.length > 0) {
      await confirmExpenses(deps, message, stored, user.id)
      // An answer that completed an expense may have crashed before closing its question.
      const answered = answeredTypes(message.text, message.sentAt)
      if (message.replyToMessageId !== undefined) {
        const question = { telegramBotMessageId: message.replyToMessageId, userId: user.id }
        // Only a question of a kind the reply answers; a dated expense replying to a currency
        // question was stored as its own expense and leaves that question open.
        for (const type of answered) {
          if (await deps.findPendingRequest({ ...question, type, at: message.sentAt })) {
            await deps.deletePendingRequest(question)
            break
          }
        }
      }
      return
    }

    // A redelivered split message confirms what it stored, however the model would read it now.
    const storedSplit = await deps.findSplitByMessage?.(message.messageId)
    if (storedSplit) {
      const users = deps.listUsers ? await deps.listUsers() : []
      await deps.sendMessage({
        chatId: message.chatId,
        text: splitSetReply(users, storedSplit),
        replyToMessageId: message.messageId,
      })
      return
    }

    if (await rejectExpiredAnswer(deps, { userId: user.id, message })) return

    const timezone = await deps.getTimezone()
    if (await answerCurrencyQuestion(deps, { userId: user.id, message, timezone })) return
    if (await answerDatesQuestion(deps, { userId: user.id, message, timezone })) return
    if (await answerStayQuestion(deps, { userId: user.id, message, timezone })) return
    if (await answerDeleteQuestion(deps, { userId: user.id, message })) return
    if (await answerChooseQuestion(deps, { userId: user.id, message, timezone })) return

    await handleNewMessage(deps, { userId: user.id, message, timezone })
  }
}

/** '/start' and '/help', with an optional '@botname' and any trailing text: answered without the classifier. */
const HELP_COMMAND = /^\/(start|help)(@\w+)?(\s|$)/i

/** Routes a message that answers no open question: a parsed or classified expense, edit, delete or query. */
async function handleNewMessage(
  deps: ClockedDeps,
  input: { userId: number; message: TelegramMessage; timezone: string },
) {
  const { userId, message, timezone } = input
  if (HELP_COMMAND.test(message.text)) {
    await deps.sendMessage({
      chatId: message.chatId,
      text: HELP,
      replyToMessageId: message.messageId,
    })
    return
  }
  const linked = await linkedExpenses(deps, message)
  if (linked.length === 0) {
    const simple = parseSimple(message.text)
    if (simple) {
      const item: ExpenseItem = { ...simple, date: null }
      await addNewExpenses(deps, { userId: userId, message, items: [item], timezone })
      return
    }
  }

  const recent =
    linked.length === 0 && deps.findLatestExpenses ? await deps.findLatestExpenses(userId) : []
  const [only] = linked
  const classification = await classifyOrLog(deps, {
    recentExpenses: recent.map(recentExpense),
    text: message.text,
    timezone,
    linkedExpense:
      only && linked.length === 1
        ? {
            amount: only.originalAmount,
            currency: only.originalCurrency,
            category: only.category,
            description: only.description,
          }
        : undefined,
  })
  if (!classification) {
    await deps.sendMessage({
      chatId: message.chatId,
      text: NOT_UNDERSTOOD,
      replyToMessageId: message.messageId,
    })
    return
  }

  const action = expenseAction(classification)
  if (action && linked.length > 0) {
    await actOnExpense(deps, { userId: userId, message, timezone, action, candidates: linked })
    return
  }
  if (action && deps.findLatestExpenses) {
    await actOnExpense(deps, {
      userId: userId,
      message,
      timezone,
      action,
      ...targetCandidates(recent, classification.target, action, message.text),
    })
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
  if (classification.intent === 'GET_TIMEZONE') {
    await deps.sendMessage({
      chatId: message.chatId,
      text: timezoneReply(timezone, message.sentAt),
      replyToMessageId: message.messageId,
    })
    return
  }
  if (classification.intent === 'GET_BALANCE' && deps.getBalance) {
    await deps.sendMessage({
      chatId: message.chatId,
      text: await balanceAnswer(deps, deps.getBalance, classification.period, timezone),
      replyToMessageId: message.messageId,
    })
    return
  }
  if (classification.intent === 'GET_SUMMARY' && deps.getMonthSummary) {
    const day = classification.period?.day
    const named = day ? monthOf(day) : classification.period?.month
    const other = named && named !== monthOf(localDay(message.sentAt, timezone)) ? named : undefined
    const people = deps.listUsers ? (await deps.listUsers()).map((user) => user.name) : []
    const filter = summaryFilter(classification.summaryFilter, people)
    const summary =
      other || filter
        ? await deps.getMonthSummary(message.sentAt, other, filter)
        : await deps.getMonthSummary(message.sentAt)
    await deps.sendMessage({
      chatId: message.chatId,
      text: [
        ...(day ? [`Resumos são por mês; segue o de ${monthLabel(monthOf(day))}.`] : []),
        filter ? filteredSummaryReply(summary, filter) : summaryReply(summary, other !== undefined),
      ].join('\n'),
      replyToMessageId: message.messageId,
    })
    return
  }
  if (classification.intent === 'LIST_EXPENSES' && deps.findGroupLatestExpenses) {
    const users = deps.listUsers ? await deps.listUsers() : []
    const latest = (await deps.findGroupLatestExpenses()).map((expense) => ({
      ...expense,
      paidBy:
        expense.userId === userId ? undefined : users.find((u) => u.id === expense.userId)?.name,
    }))
    await deps.sendMessage({
      chatId: message.chatId,
      text: latestExpensesReply(latest),
      replyToMessageId: message.messageId,
    })
    return
  }
  if (classification.intent === 'SET_SPLIT' && classification.split && deps.setSplit) {
    await setSplit(deps, deps.setSplit, { userId, message, timezone, split: classification.split })
    return
  }
  if (
    (classification.intent === 'GET_SPLIT' || classification.intent === 'WHO_PAYS') &&
    deps.getSplitForMonth &&
    (classification.intent === 'GET_SPLIT' || deps.getMonthSummary)
  ) {
    await answerSplit(deps, {
      userId,
      message,
      timezone,
      whoPays: classification.intent === 'WHO_PAYS',
      getSplitForMonth: deps.getSplitForMonth,
      getMonthSummary: deps.getMonthSummary,
    })
    return
  }
  if (classification.intent === 'SET_TIMEZONE' && classification.timezone) {
    await setTimezone(deps, { userId: userId, message, timezone: classification.timezone })
    return
  }
  if (classification.intent === 'SET_BUDGET' && classification.budget) {
    await setBudget(deps, { userId: userId, message, timezone, budget: classification.budget })
    return
  }
  if (classification.intent !== 'ADD_EXPENSE' || classification.items.length === 0) {
    await rejectDatesAnswer(deps, { userId: userId, message })
    await rejectStayAnswer(deps, { userId: userId, message })
    return
  }
  const missing = impossibleDate(message.text)
  if (missing) {
    await deps.sendMessage({
      chatId: message.chatId,
      text: `Essa data não existe (${missing}). Envie o gasto de novo com a data certa.`,
      replyToMessageId: message.messageId,
    })
    return
  }
  const stated = classification.items.flatMap((item) => (item.amount === null ? [] : [item.amount]))
  if (stated.some((amount) => amount <= 0)) {
    await deps.sendMessage({
      chatId: message.chatId,
      text: stated.some((amount) => amount < 0) ? AMOUNT_NEGATIVE : AMOUNT_NOT_POSITIVE,
      replyToMessageId: message.messageId,
    })
    return
  }
  const items = withAmounts(classification.items)
  if (!items) {
    await deps.sendMessage({
      chatId: message.chatId,
      text: AMOUNT_MISSING,
      replyToMessageId: message.messageId,
    })
    return
  }
  const checked = keepStatedDates(message.text, items)
  const question = nextQuestion(checked)
  if (question?.type === 'stay' && inClosedMonth(checked, message.sentAt, timezone)) {
    await sendClosedMonth(deps, message)
    return
  }
  if (question) {
    await ask(deps, { userId: userId, message, ...question })
    return
  }
  await addNewExpenses(deps, { userId: userId, message, items: checked, timezone })
}

const stayPayloadSchema = z.object({ outbound: z.iso.date().nullable() })

/**
 * The question the items still need before they are saved, in the order the bot asks: the currency,
 * then a flight's stay (with its day when that is unknown too), then the dates of a vague period.
 */
function nextQuestion(
  items: ExpenseItem[],
): { type: PendingRequest['type']; text: string; payload?: unknown } | undefined {
  if (items.some((item) => item.currency === null)) {
    return { type: 'currency', text: currencyQuestion(missingCurrency(items)) }
  }
  const flights = items.filter((item) => flightNeeds(item))
  const [flight] = flights
  if (flight) {
    // ponytail: one outbound day per question; flights on different days in one message share the first one's.
    const dayKnown = flights.every((item) => flightNeeds(item) === 'stay')
    return dayKnown
      ? { type: 'stay', text: STAY_QUESTION, payload: { outbound: flight.usageStart } }
      : { type: 'stay', text: FLIGHT_QUESTION, payload: { outbound: null } }
  }
  if (items.some(hasUnclearPeriod)) return { type: 'dates', text: DATES_QUESTION }
  return undefined
}

/**
 * When the text writes exactly two numeric dates and one item has a period, the period must keep
 * those days and months in that order; a model that moved the end ('28/12 a 22/12' -> 22/01) makes
 * the period unclear so the bot asks. A one-day period is exempt unless the item is lodging or a
 * flight: a stay saved as one night, or a flight with no end, under a stated range is unclear too.
 */
function keepStatedDates(text: string, items: ExpenseItem[]) {
  const dates = statedDateRange(text)
  const periods = items.filter((item) => item.usageStart)
  const [period] = periods
  if (!dates || periods.length !== 1 || !period?.usageStart) return items
  // A one-day period (a bus there and back) keeps only the first date; a stay and a flight span both.
  const oneDay = !period.usageEnd || period.usageEnd === period.usageStart
  const days = oneDay && period.category !== 'lodging' && !period.flight ? 1 : 2
  const kept = [period.usageStart, period.usageEnd]
    .slice(0, days)
    .every(
      (iso, i) =>
        Number(iso?.slice(8, 10)) === dates[i]?.day && Number(iso?.slice(5, 7)) === dates[i]?.month,
    )
  return kept
    ? items
    : items.map((item) => (item === period ? { ...item, periodVague: true } : item))
}

/** The classifier's filter with a person kept only when it is a known name; undefined when nothing narrows it. */
function summaryFilter(
  filter: Classification['summaryFilter'],
  people: string[],
): SummaryFilter | undefined {
  const category = filter?.category ?? null
  const person = people.find((name) => name === filter?.person) ?? null
  return category || person ? { category, person } : undefined
}

/** Saves new expenses unless one falls in a closed month; then nothing is saved and the user is told. */
async function addNewExpenses(deps: Deps, input: Parameters<typeof addExpenses>[1]) {
  const { message, items, timezone } = input
  if (!inClosedMonth(items, message.sentAt, timezone)) return addExpenses(deps, input)
  await sendClosedMonth(deps, message)
}

/** Whether an item's usage starts in a closed month; a flight's by its outbound day even before its stay is known. */
function inClosedMonth(items: ExpenseItem[], sentAt: Date, timezone: string) {
  return items.some((item) => {
    const usageStart =
      statedUsage(item)?.usageStart ??
      (item.flight ? item.usageStart : null) ??
      item.date ??
      localDay(sentAt, timezone)
    return isClosedMonth({ usageStart }, sentAt, timezone)
  })
}

async function sendClosedMonth(deps: Deps, message: TelegramMessage) {
  await deps.sendMessage({
    chatId: message.chatId,
    text: NEW_EXPENSE_MONTH_CLOSED,
    replyToMessageId: message.messageId,
  })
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
  if (budget.amount <= 0) {
    await reply(BUDGET_NOT_POSITIVE)
    return
  }
  // A budget with no currency is in reais, the couple's base currency.
  if (budget.currency !== null && budget.currency !== 'BRL') {
    await reply(BUDGET_NOT_IN_REAIS)
    return
  }
  const today = localDay(message.sentAt, timezone)
  const effectiveFrom = budgetStart(today, budget.month, budget.year)
  if (effectiveFrom < `${monthOf(today)}-01`) {
    await reply(budgetMonthClosedReply(monthOf(today)))
    return
  }
  const stored = await deps.setBudget({
    amount: budget.amount.toFixed(2),
    effectiveFrom,
    userId,
    telegramUserMessageId: message.messageId,
  })
  // A redelivery confirms what the first delivery stored, even if the model now reads it differently.
  const next = await deps.findNextBudget?.(stored.effectiveFrom)
  await reply(budgetSetReply(stored.monthlyAmount, stored.effectiveFrom, next))
}

/** Saves each person's share from the month the message names (see budgetStart) and confirms it. */
async function setSplit(
  deps: Deps,
  store: NonNullable<Deps['setSplit']>,
  input: {
    userId: number
    message: TelegramMessage
    timezone: string
    split: NonNullable<Classification['split']>
  },
) {
  const { userId, message, timezone, split } = input
  const reply = (text: string) =>
    deps.sendMessage({ chatId: message.chatId, text, replyToMessageId: message.messageId })
  const users = deps.listUsers ? await deps.listUsers() : []
  const other = otherName(users, userId)
  const resolved = resolveSplit(users, split.shares, userId)
  if ('error' in resolved) {
    await reply(resolved.error === 'who' ? whoQuestion(other) : splitSumReply(resolved.sum))
    return
  }
  const today = localDay(message.sentAt, timezone)
  const effectiveFrom = budgetStart(today, split.month, split.year)
  if (effectiveFrom < `${monthOf(today)}-01`) {
    await reply(splitMonthClosedReply(other))
    return
  }
  // A redelivery confirms what the first delivery stored, even if the model now reads it differently.
  const stored = await store({
    shares: resolved.shares,
    effectiveFrom,
    userId,
    telegramUserMessageId: message.messageId,
  })
  await reply(splitSetReply(users, stored))
}

/** Shows the current month's split, or who should pay next to keep this month's spending at it. */
async function answerSplit(
  deps: Deps,
  input: {
    userId: number
    message: TelegramMessage
    timezone: string
    whoPays: boolean
    getSplitForMonth: NonNullable<Deps['getSplitForMonth']>
    getMonthSummary: Deps['getMonthSummary']
  },
) {
  const { userId, message, timezone } = input
  const reply = (text: string) =>
    deps.sendMessage({ chatId: message.chatId, text, replyToMessageId: message.messageId })
  const users = deps.listUsers ? await deps.listUsers() : []
  const split = await input.getSplitForMonth(`${monthOf(localDay(message.sentAt, timezone))}-01`)
  if (!split) {
    await reply(splitMissingReply(otherName(users, userId)))
    return
  }
  if (!input.whoPays || !input.getMonthSummary) {
    await reply(splitReply(users, split))
    return
  }
  await reply(whoPaysReply(users, split, await input.getMonthSummary(message.sentAt)))
}

const DAILY_BALANCE_TODAY_ONLY = 'O saldo diário é só para hoje.'
const OTHER_MONTH_UNAVAILABLE = 'Só tenho o saldo de hoje e deste mês.'

/**
 * The answer to a balance question: a named month other than the current one gets that month's
 * balance, and a named day other than today is told the daily figure is only for today.
 */
async function balanceAnswer(
  deps: ClockedDeps,
  getBalance: () => Promise<Balance | null>,
  period: Classification['period'],
  timezone: string,
) {
  const today = localDay(deps.now(), timezone)
  const day = period?.day
  const month = day ? monthOf(day) : period?.month
  const notes = day && day !== today ? [DAILY_BALANCE_TODAY_ONLY] : []
  if (month && month !== monthOf(today)) {
    if (deps.getMonthBalance) {
      return [...notes, monthBalanceReply(month, await deps.getMonthBalance(month))].join('\n')
    }
    notes.push(OTHER_MONTH_UNAVAILABLE)
  }
  return [...notes, balanceReply(await getBalance())].join('\n')
}

/** The items when every one states a positive amount; undefined when any lacks one or is not above zero, so nothing is saved. */
function missingCurrency(items: ExpenseItem[]) {
  return items.filter((item) => item.currency === null)
}

function withAmounts(items: Classification['items']): ExpenseItem[] | undefined {
  return items.every((item): item is ExpenseItem => item.amount !== null && item.amount > 0)
    ? items
    : undefined
}

async function classifyOrLog(
  deps: ClockedDeps,
  input: Omit<Parameters<Deps['classify']>[0], 'now'> & { now?: Date },
) {
  // Outside the try: a database failure bubbles so Telegram redelivers, unlike a model failure.
  const users = deps.listUsers ? (await deps.listUsers()).map((user) => user.name) : undefined
  try {
    return await deps.classify({ ...input, users, now: input.now ?? deps.now() })
  } catch (error) {
    const reason = error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error'
    console.error(`handle-message: classify failed (${reason})`)
    return undefined
  }
}

/** The live expenses the replied-to bot message confirmed; none for a non-reply or when editing is unwired. */
async function linkedExpenses(deps: Deps, message: TelegramMessage) {
  if (message.replyToMessageId === undefined) return []
  if (!deps.findExpensesByBotMessage || !deps.updateExpense) return []
  return deps.findExpensesByBotMessage(message.replyToMessageId)
}

type ExpenseAction = { kind: 'edit'; changes: EditChanges } | { kind: 'delete' }

/** The edit (with at least one changed field) or delete the classification asks for, if any. */
function expenseAction(classification: Classification): ExpenseAction | undefined {
  const { intent, changes } = classification
  if (intent === 'DELETE_EXPENSE') return { kind: 'delete' }
  if (intent !== 'EDIT_EXPENSE' || !changes) return undefined
  return Object.values(changes).some((value) => value != null)
    ? { kind: 'edit', changes }
    : undefined
}

function recentExpense(row: StoredExpense): RecentExpense {
  return {
    id: row.id,
    date: row.usageStart,
    description: row.description,
    amount: row.originalAmount,
    currency: row.originalCurrency,
  }
}

// ponytail: a word list is a heuristic; a correction worded otherwise is asked about, and the model may drift. A real intent check if it asks too often.
const CORRECTION_CUE =
  /\b(?:(?:corrig|corrij|muda|troca|errad|errei)\w*|na verdade|era|eram|foi|foram|nao foi|actually|wrong)\b/

/**
 * The recent expenses an edit or delete may target: the one the model picked, applied directly, else
 * the ones it named, always asked about. Ids outside the list are never trusted.
 */
function targetCandidates(
  recent: StoredExpense[],
  target: Classification['target'],
  action: ExpenseAction,
  text: string,
) {
  const picked = recent.find((row) => row.id === target?.expenseId)
  // A picked edit is applied only when the text reads as a correction, so a model's guess cannot silently rewrite an expense.
  if (picked) {
    const cued = CORRECTION_CUE.test(
      text
        .normalize('NFD')
        .replace(/\p{Diacritic}/gu, '')
        .toLowerCase(),
    )
    return { candidates: [picked], choose: action.kind === 'edit' && !cued }
  }
  return { candidates: recent.filter((row) => target?.candidateIds.includes(row.id)), choose: true }
}

/**
 * Edits or asks to delete the one candidate; asks which one by number when there are several or
 * `choose` is set, and says so when there are none.
 */
async function actOnExpense(
  deps: ClockedDeps,
  input: {
    userId: number
    message: TelegramMessage
    timezone: string
    action: ExpenseAction
    candidates: StoredExpense[]
    /** Ask even for a single candidate, because the model only guessed it. */
    choose?: boolean
  },
) {
  const { userId, message, timezone, action, candidates, choose = false } = input
  const [expense] = candidates
  if (!expense) {
    await deps.sendMessage({
      chatId: message.chatId,
      text: EXPENSE_NOT_FOUND,
      replyToMessageId: message.messageId,
    })
    return
  }
  if (candidates.length > 1 || choose) {
    await ask(deps, {
      userId,
      message,
      type: 'choose_expense',
      text: chooseExpenseQuestion(candidates, action.kind),
      payload: {
        candidateIds: candidates.map((row) => row.id),
        action: action.kind,
        changes: action.kind === 'edit' ? action.changes : null,
      } satisfies z.infer<typeof choosePayloadSchema>,
    })
    return
  }
  if (action.kind === 'edit') {
    await editExpense(deps, { userId, message, expense, changes: action.changes, timezone })
  } else {
    await askDelete(deps, { userId, message, expenses: [expense], timezone })
  }
}

/** One or more 1-2 digit numbers separated by commas, spaces or 'e'. */
const CHOICE = /^\s*\d{1,2}(?:(?:\s*,\s*|\s+e\s+|\s+)\d{1,2})*\s*$/i

const choosePayloadSchema = z.object({
  candidateIds: z.array(z.number().int()).min(1),
  action: z.enum(['edit', 'delete']),
  changes: editChangesSchema.nullable(),
})

/**
 * Answers the author's in-time numeric reply to a 'which expense' question by applying the edit or
 * asking to confirm the delete for that expense. Returns false when the message is not such a reply,
 * so it is handled as a new message.
 */
async function answerChooseQuestion(
  deps: ClockedDeps,
  input: { userId: number; message: TelegramMessage; timezone: string },
) {
  const { userId, message, timezone } = input
  if (!CHOICE.test(message.text) || !deps.findLiveExpensesByIds) return false
  const choices = message.text.match(/\d+/g)?.map(Number) ?? []
  const request =
    message.replyToMessageId !== undefined
      ? await deps.findPendingRequest({
          telegramBotMessageId: message.replyToMessageId,
          userId,
          type: 'choose_expense',
          at: message.sentAt,
        })
      : await findPlainAnswerTarget(deps, { userId, message, type: 'choose_expense' })
  if (!request) return false
  const question = { telegramBotMessageId: request.telegramBotMessageId, userId }
  const payload = choosePayloadSchema.parse(request.payload)
  // Several numbers only answer a delete question.
  if (choices.length > 1 && payload.action !== 'delete') return false
  const ids = [...new Set(choices)].map((choice) => payload.candidateIds[choice - 1])
  const picked = ids.filter((id) => id !== undefined)
  if (picked.length < ids.length) {
    await deps.sendMessage({
      chatId: message.chatId,
      text: chooseOutOfRange(payload.candidateIds.length),
      replyToMessageId: message.messageId,
    })
    return true
  }

  const candidates = await deps.findLiveExpensesByIds(picked)
  const action: ExpenseAction =
    payload.action === 'edit' && payload.changes
      ? { kind: 'edit', changes: payload.changes }
      : { kind: 'delete' }
  if (picked.length > 1 && candidates.length > 0) {
    await askDelete(deps, { userId, message, expenses: candidates, timezone })
  } else {
    await actOnExpense(deps, { userId, message, timezone, action, candidates })
  }
  await deps.deletePendingRequest(question)
  return true
}

/**
 * Applies an edit to the expense and confirms it with the balance, re-linking the expense to the new
 * confirmation. Refuses expenses of closed months, before or after the edit.
 */
async function editExpense(
  deps: ClockedDeps,
  input: {
    userId: number
    message: TelegramMessage
    expense: StoredExpense
    changes: EditChanges
    timezone: string
  },
) {
  const { userId, message, expense, changes, timezone } = input
  const reply = (text: string) =>
    deps.sendMessage({ chatId: message.chatId, text, replyToMessageId: message.messageId })
  const { updateExpense } = deps
  if (!updateExpense) throw new Error('editExpense needs updateExpense')

  let edited: StoredExpense | undefined = expense
  // A row written after the reply was sent was already edited by it (a redelivery after a failed
  // reply), so it is only confirmed again. Telegram dates are whole seconds, so the reply counts as
  // sent at the start of its second.
  // ponytail: a reply sent within the same second the row was last written is taken as applied; a column naming the last edit's message if that ever happens.
  if (expense.updatedAt <= message.sentAt) {
    const users = changes.paidBy && deps.listUsers ? await deps.listUsers() : []
    const payerId = payerOf(users, changes.paidBy, userId)
    const fields = editedFields(expense, changes, timezone, payerId)
    const now = deps.now()
    if (isClosedMonth(expense, now, timezone) || isClosedMonth(fields, now, timezone)) {
      await reply(EXPENSE_MONTH_CLOSED)
      return
    }
    edited = await applyExpenseEdit(
      { convert: deps.convert, updateExpense },
      expense,
      fields,
      changes.correctedBrlAmount,
    )
    // Deleted between the lookup and the update.
    if (!edited) return
  }
  const { messageId } = await reply(
    await confirmationText(deps, [edited], 'Atualizado', userId, [expense]),
  )
  await deps.setBotMessageId([edited.id], messageId)
}

const deletePayloadSchema = z.object({ expenseIds: z.array(z.number().int()).min(1) })

/**
 * Asks to confirm deleting the expenses; nothing is deleted until a 'sim' to the question. Refuses
 * when any is in a closed month.
 */
async function askDelete(
  deps: ClockedDeps,
  input: { userId: number; message: TelegramMessage; expenses: StoredExpense[]; timezone: string },
) {
  const { userId, message, expenses, timezone } = input
  const reply = (text: string) =>
    deps.sendMessage({ chatId: message.chatId, text, replyToMessageId: message.messageId })
  if (!deps.softDeleteExpenses) return
  if (expenses.some((expense) => isClosedMonth(expense, deps.now(), timezone))) {
    await reply(EXPENSE_MONTH_CLOSED)
    return
  }
  await ask(deps, {
    userId,
    message,
    type: 'confirm_delete',
    text: deleteQuestion(expenses),
    payload: { expenseIds: expenses.map((expense) => expense.id) } satisfies z.infer<
      typeof deletePayloadSchema
    >,
  })
}

/**
 * Answers the author's in-time reply to a delete question: 'sim' soft-deletes the expenses and replies
 * with the balance, 'não' keeps them, anything else asks again. A plain message that reads as 'sim' or
 * 'não' answers the author's latest open delete question the same way. Returns false when the message
 * is not such an answer, so it is handled as a new message.
 */
async function answerDeleteQuestion(
  deps: ClockedDeps,
  input: { userId: number; message: TelegramMessage },
) {
  const { userId, message } = input
  if (!deps.softDeleteExpenses) return false
  const answer = parseYesNo(message.text)
  const request =
    message.replyToMessageId !== undefined
      ? await deps.findPendingRequest({
          telegramBotMessageId: message.replyToMessageId,
          userId,
          type: 'confirm_delete',
          at: message.sentAt,
        })
      : answer !== undefined
        ? await findPlainAnswerTarget(deps, { userId, message, type: 'confirm_delete' })
        : undefined
  if (!request) return false
  const question = { telegramBotMessageId: request.telegramBotMessageId, userId }

  if (answer === undefined) {
    await ask(deps, {
      userId,
      message,
      type: 'confirm_delete',
      text: DELETE_ANSWER_UNCLEAR,
      original: { message: request.originalMessage, sentAt: request.originalSentAt },
      payload: request.payload,
    })
  } else {
    const reply = (text: string) =>
      deps.sendMessage({ chatId: message.chatId, text, replyToMessageId: message.messageId })
    if (answer) {
      const { expenseIds } = deletePayloadSchema.parse(request.payload)
      const rows = (await deps.findLiveExpensesByIds?.(expenseIds)) ?? []
      await deps.softDeleteExpenses(expenseIds)
      const head = rows.length > 0 ? rows.map(deletedLine) : [EXPENSE_DELETED]
      await reply(
        (deps.balanceLines ? [...head, ...(await deps.balanceLines([]))] : head).join('\n'),
      )
    } else {
      await reply(EXPENSE_KEPT)
    }
  }
  await deps.deletePendingRequest(question)
  return true
}

/**
 * Re-extracts an edited message and updates the live expenses it created to match, then confirms the
 * changed ones in a reply to it. Does nothing when it created none or nothing changed. Refuses when a
 * changed expense is in a closed month. When the text no longer reads as any expense, asks to delete the
 * live ones; when it reads as another number of them, explains that and suggests a reply-edit.
 */
async function applyEditedMessage(deps: ClockedDeps, message: TelegramMessage, userId: number) {
  const { updateExpense } = deps
  if (!updateExpense) return
  // Deleted rows still hold their item's position in the message.
  const rows = await deps.findExpensesByMessage(message.messageId)
  const live = rows
    .filter((row) => row.deletedAt === null)
    .sort((a, b) => a.itemIndex - b.itemIndex)
  if (rows.length === 0) {
    await answerEditedQuestion(deps, message, userId)
    return
  }
  if (live.length === 0) return

  const reply = (text: string) =>
    deps.sendMessage({ chatId: message.chatId, text, replyToMessageId: message.messageId })
  const timezone = await deps.getTimezone()
  const extracted = await extractItems(deps, message, timezone)
  if (!extracted) return
  const { items, byClassifier, noExpense } = extracted
  if (noExpense) {
    // An edited answer (currency or dates) is not an expense: deleting the rows it completed is not what editing a reply means.
    if (answeredTypes(message.text, message.sentAt).length > 0) {
      await reply(EDIT_NOT_APPLIED)
      return
    }
    if (live.some((row) => isClosedMonth(row, deps.now(), timezone))) {
      await reply(EXPENSE_MONTH_CLOSED)
      return
    }
    await ask(deps, {
      userId,
      message,
      type: 'confirm_delete',
      text: `${EDITED_NO_EXPENSE} ${deleteQuestion(live)}`,
      payload: { expenseIds: live.map((row) => row.id) } satisfies z.infer<
        typeof deletePayloadSchema
      >,
    })
    return
  }
  if (items.length !== rows.length) {
    await reply(items.length === 0 ? EDIT_NOT_APPLIED : editCountChanged(rows.length, items.length))
    return
  }

  const users = deps.listUsers && items.some((item) => item.paidBy) ? await deps.listUsers() : []
  const edits = live
    .map((expense) => {
      const changes = changesFromItem(expense, items[expense.itemIndex] as ExpenseItem, timezone)
      // The classifier rewords descriptions and may pick another category on every run, so only
      // the simple parser's deterministic reading may change them.
      if (byClassifier) Object.assign(changes, { category: null, description: null })
      const payerId = payerOf(users, changes.paidBy, userId)
      return { expense, fields: editedFields(expense, changes, timezone, payerId) }
    })
    .filter(({ expense, fields }) => !isUnchanged(expense, fields))
  if (edits.length === 0) return

  const now = deps.now()
  const locked = edits.some(
    ({ expense, fields }) =>
      isClosedMonth(expense, now, timezone) || isClosedMonth(fields, now, timezone),
  )
  if (locked) {
    await reply(EXPENSE_MONTH_CLOSED)
    return
  }

  const edited: StoredExpense[] = []
  for (const { expense, fields } of edits) {
    const row = await applyExpenseEdit({ convert: deps.convert, updateExpense }, expense, fields)
    if (row) edited.push(row)
  }
  if (edited.length === 0) return
  const { messageId } = await reply(
    await confirmationText(
      deps,
      edited,
      'Atualizado',
      userId,
      edits.map((e) => e.expense),
    ),
  )
  await deps.setBotMessageId(
    edited.map((row) => row.id),
    messageId,
  )
}

/**
 * An edited message that created no expense answers the open currency or dates question asked about
 * it: the edited text is handled as a new message and the question closed. Does nothing without such
 * a question.
 * ponytail: the question is matched by the message's send time, as pending requests store no message id; two messages sent in the same second would both match. A column naming the user message if that ever happens.
 * An edited message with no rows and no open question stays ignored: an old chat message edited into
 * an expense must not create one, and an answered question's expense is keyed by the reply.
 */
async function answerEditedQuestion(deps: ClockedDeps, message: TelegramMessage, userId: number) {
  const open = await deps.findPendingRequestsForMessage?.({
    userId,
    originalSentAt: message.sentAt,
    at: deps.now(),
  })
  if (!open || open.length === 0) return
  await handleNewMessage(deps, { userId, message, timezone: await deps.getTimezone() })
  // Close the old question only when the edit produced something: stored expenses or a newer question.
  const handled =
    (await deps.findExpensesByMessage(message.messageId)).length > 0 ||
    (
      (await deps.findPendingRequestsForMessage?.({
        userId,
        originalSentAt: message.sentAt,
        at: deps.now(),
      })) ?? []
    ).some((r) => !open.some((o) => o.telegramBotMessageId === r.telegramBotMessageId))
  if (!handled) return
  for (const { telegramBotMessageId } of open) {
    await deps.deletePendingRequest({ telegramBotMessageId, userId })
  }
}

/** The expense items of a message, by the simple parser or else the classifier, dated by its original send time; undefined when the classifier fails. `noExpense` is set when the text reads as no expense at all, as opposed to items lacking an amount. */
async function extractItems(
  deps: ClockedDeps,
  message: TelegramMessage,
  timezone: string,
): Promise<{ items: ExpenseItem[]; byClassifier: boolean; noExpense: boolean } | undefined> {
  const simple = parseSimple(message.text)
  if (simple) return { items: [{ ...simple, date: null }], byClassifier: false, noExpense: false }
  const classification = await classifyOrLog(deps, {
    text: message.text,
    timezone,
    now: message.sentAt,
  })
  if (!classification) return undefined
  // An item without an amount cannot be applied, so it reads as a different set of expenses.
  const stated =
    classification.intent === 'ADD_EXPENSE' ? (withAmounts(classification.items) ?? []) : []
  // A period the model moved away from the stated dates cannot be applied, like an item without an amount.
  const kept = keepStatedDates(message.text, stated)
  const items = kept.some((item, i) => item !== stated[i]) ? [] : stated
  const noExpense = classification.intent !== 'ADD_EXPENSE' || classification.items.length === 0
  return { items, byClassifier: true, noExpense }
}

/** The kinds of question a reply could answer, judged by its text alone; the day only decides parseability. */
function answeredTypes(text: string, sentAt: Date): PendingRequest['type'][] {
  const day = sentAt.toISOString().slice(0, 10)
  const types: PendingRequest['type'][] = []
  if (parseCurrencyReply(text)) types.push('currency')
  if (parseDatesReply(text, day)) types.push('dates')
  // A stay answer reads against an outbound day; the reply's own day stands in for it.
  if (parseStayReply(text, day, day) || parseStayReply(text, null, day)) types.push('stay')
  return types
}

// The currency of a currency answer, appended to the original text when the dates are asked next.
const NOTED_CURRENCY = / \(([A-Z]{3})\)$/

/** Saves nothing yet: asks once for what the message lacks (currency, a flight's stay or dates) and waits for the reply. */
async function ask(
  deps: ClockedDeps,
  input: {
    userId: number
    message: TelegramMessage
    type: PendingRequest['type']
    text: string
    /** What the request re-classifies when answered; the message's own text and time by default. */
    original?: { message: string; sentAt: Date }
    payload?: unknown
  },
) {
  const { userId, message, type, text, original, payload } = input
  // A plain 'sim' must never be able to pick between delete questions, so only the newest stays open;
  // an older one expires, so a reply to it is told so instead of being dropped.
  if (type === 'confirm_delete') {
    await deps.expirePendingRequestsOfType?.({ userId, type, at: deps.now() })
  }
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
    payload,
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
  // A reply without digits that names no known currency ('pesos argentinos') is left to the classifier.
  if (!currency && /\d/.test(input.message.text)) return false
  if (!currency) {
    return completeQuestion(deps, {
      ...input,
      type: 'currency',
      followUp: input.message.text.trim(),
      reclassify: true,
      fill: () => (items) => items,
    })
  }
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
      return (stated) => {
        // The re-classified original may move its dates again; the answer replaces such a period.
        const items = keepStatedDates(request.originalMessage, stated)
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
 * Completes the flight of an open stay question when the message is its author's in-time reply naming
 * the stay (and the outbound day, when the question asked for it too). The stay goes to every flight
 * still lacking one, or to every flight when the original is no longer read that way; the outbound day
 * the question was asked about wins over a re-classified one.
 */
async function answerStayQuestion(
  deps: ClockedDeps,
  input: { userId: number; message: TelegramMessage; timezone: string },
) {
  const { message, timezone } = input
  return completeQuestion(deps, {
    ...input,
    type: 'stay',
    fill: (request) => {
      const outbound = stayPayloadSchema.safeParse(request.payload).data?.outbound ?? null
      const usage = parseStayReply(
        message.text,
        outbound,
        localDay(request.originalSentAt, timezone),
      )
      if (!usage) return undefined
      return (stated) => {
        // A range the re-classified original moves again is replaced by the answer, as for dates.
        const items = keepStatedDates(request.originalMessage, stated)
        // A re-classified original that invents a stay never outranks the answer to the question.
        const anyNeeds = items.some(flightNeeds)
        const noted = NOTED_CURRENCY.exec(request.originalMessage)?.[1] ?? null
        return items.map((item) => {
          const stayed = (anyNeeds ? flightNeeds(item) : item.flight)
            ? { ...item, ...usage, duration: null, periodVague: false }
            : item
          return { ...stayed, currency: stayed.currency ?? noted }
        })
      }
    },
  })
}

/** Tells the author replying to a question that has expired (of any type) so, and closes it. Returns true when it did. */
async function rejectExpiredAnswer(
  deps: Deps,
  input: { userId: number; message: TelegramMessage },
) {
  const { userId, message } = input
  if (message.replyToMessageId === undefined || !deps.findAnyPendingRequest) return false
  // A reply with an amount ('táxi 30 reais') is an expense of its own, not a late answer.
  const { text, sentAt } = message
  if (/\d/.test(text) && !CHOICE.test(text) && answeredTypes(text, sentAt).length === 0) {
    return false
  }
  const question = { telegramBotMessageId: message.replyToMessageId, userId }
  const request = await deps.findAnyPendingRequest(question)
  if (!request || request.expiresAt > message.sentAt) return false
  const asksForExpense =
    request.type === 'currency' || request.type === 'dates' || request.type === 'stay'
  await deps.sendMessage({
    chatId: message.chatId,
    text: asksForExpense ? QUESTION_EXPIRED : REQUEST_EXPIRED,
    replyToMessageId: message.messageId,
  })
  await deps.deletePendingRequest(question)
  return true
}

/** Tells the author of an open dates question that their reply was not read as dates; the question stays open for another reply. */
async function rejectDatesAnswer(deps: Deps, input: { userId: number; message: TelegramMessage }) {
  const { userId, message } = input
  if (message.replyToMessageId === undefined) return
  const request = await deps.findPendingRequest({
    telegramBotMessageId: message.replyToMessageId,
    userId,
    type: 'dates',
    at: message.sentAt,
  })
  if (!request) return
  await deps.sendMessage({
    chatId: message.chatId,
    text: DATES_NOT_UNDERSTOOD,
    replyToMessageId: message.messageId,
  })
}

/** Asks the author of an open stay question for an estimate when their reply gave no stay; the question stays open. */
async function rejectStayAnswer(deps: Deps, input: { userId: number; message: TelegramMessage }) {
  const { userId, message } = input
  if (message.replyToMessageId === undefined) return
  const request = await deps.findPendingRequest({
    telegramBotMessageId: message.replyToMessageId,
    userId,
    type: 'stay',
    at: message.sentAt,
  })
  if (!request) return
  const outbound = stayPayloadSchema.safeParse(request.payload).data?.outbound ?? null
  await deps.sendMessage({
    chatId: message.chatId,
    text: outbound ? STAY_NOT_UNDERSTOOD : FLIGHT_NOT_UNDERSTOOD,
    replyToMessageId: message.messageId,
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
    /** A currency answer that leaves a period or a flight's stay unclear asks for it instead of saving; the ISO code is added to the original text. */
    followUp?: string
    /** The reply is no known currency word: the original text with the reply appended is re-classified, and a currency it still lacks leaves the question open. */
    reclassify?: boolean
    fill: (request: PendingRequest) => ((items: ExpenseItem[]) => ExpenseItem[]) | undefined
  },
) {
  const { userId, message, timezone, type, fill, followUp, reclassify } = input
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
  const classification = await classifyOrLog(deps, {
    text: reclassify
      ? `${request.originalMessage} (${message.text.trim()})`
      : request.originalMessage,
    timezone,
    now: originalSentAt,
  })
  if (!classification) return true
  const notUnderstood = async () => {
    await deps.sendMessage({
      chatId: message.chatId,
      text: CURRENCY_NOT_UNDERSTOOD,
      replyToMessageId: message.messageId,
    })
    return true
  }
  if (reclassify && classification.intent !== 'ADD_EXPENSE') return notUnderstood()
  if (classification.intent === 'ADD_EXPENSE') {
    const stated = withAmounts(classification.items)
    const completed = stated && complete(stated)
    // A dates or stay answer already replaced the stated period, which keepStatedDates would flag again.
    const items =
      type === 'dates' || type === 'stay' || !completed
        ? completed
        : keepStatedDates(request.originalMessage, completed)
    if (reclassify && items?.some((item) => item.currency === null)) return notUnderstood()
    const question = items && nextQuestion(items)
    if (!items) {
      await deps.sendMessage({
        chatId: message.chatId,
        text: AMOUNT_MISSING,
        replyToMessageId: message.messageId,
      })
    } else if (question?.type === 'currency') {
      // The re-classified text lost the currency; ask again rather than drop the expense.
      await ask(deps, {
        userId,
        message,
        ...question,
        original: { message: request.originalMessage, sentAt: originalSentAt },
      })
    } else if (question?.type === 'stay' && inClosedMonth(items, originalSentAt, timezone)) {
      await sendClosedMonth(deps, message)
    } else if (question) {
      await ask(deps, {
        userId,
        message,
        ...question,
        original: {
          message: followUp ? `${request.originalMessage} (${followUp})` : request.originalMessage,
          sentAt: originalSentAt,
        },
      })
    } else {
      await addNewExpenses(deps, {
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
