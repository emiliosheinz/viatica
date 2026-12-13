import { generateText, type LanguageModel, Output } from 'ai'
import { z } from 'zod'
import { CATEGORIES } from '../expenses/categories.ts'
import { durationSchema } from '../expenses/stay.ts'
import { localDay, monthOf } from '../time/timezone.ts'

export const INTENTS = [
  'ADD_EXPENSE',
  'EDIT_EXPENSE',
  'DELETE_EXPENSE',
  'SET_BUDGET',
  'SET_TIMEZONE',
  'GET_TIMEZONE',
  'GET_BALANCE',
  'GET_SUMMARY',
  'LIST_EXPENSES',
  'SET_SPLIT',
  'GET_SPLIT',
  'WHO_PAYS',
  'HELP',
  'NONE',
] as const

/** The fields an edit changes; the others are left out. */
export const editChangesSchema = z.object({
  amount: z.number().positive().max(999_999_999.99).multipleOf(0.01).nullish(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullish(),
  category: z.enum(CATEGORIES).nullish(),
  description: z.string().trim().min(1).nullish(),
  date: z.iso.date().nullish(),
  usageStart: z.iso.date().nullish(),
  usageEnd: z.iso.date().nullish(),
  duration: durationSchema.nullish(),
  // The bot subtracts it from the target expense, which the model may not know yet.
  refundAmount: z.number().positive().max(999_999_999.99).multipleOf(0.01).nullish(),
  correctedBrlAmount: z.number().positive().max(999_999_999.99).multipleOf(0.01).nullish(),
  // A Group members name, or SENDER_PAID; the bot only trusts a name it finds among the users.
  paidBy: z.string().trim().min(1).nullish(),
})

/** The `paidBy` of an edit that says the sender paid, since the model is not told the sender's name. */
export const SENDER_PAID = 'me'

const classificationSchema = z
  .object({
    intent: z.enum(INTENTS),
    items: z.array(
      z.object({
        // Whole cents up to the simple parser's cap, so the amount stores exactly as numeric(14, 2).
        // Null when the message states none, so the model never has to invent one. Zero and negative
        // pass so the handler can answer them instead of the model failing the schema.
        amount: z.number().min(-999_999_999.99).max(999_999_999.99).multipleOf(0.01).nullable(),
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/)
          .nullable(),
        category: z.enum(CATEGORIES),
        description: z.string(),
        date: z.iso.date().nullable(),
        // Optional so models may leave them out; add-expenses checks the period's order.
        usageStart: z.iso.date().nullish(),
        usageEnd: z.iso.date().nullish(),
        periodVague: z.boolean().nullish(),
        perNight: z.boolean().nullish(),
        // Optional so models may leave them out; a flight's stay end is computed from the duration.
        flight: z.boolean().nullish(),
        duration: durationSchema.nullish(),
        // Optional so models may leave it out; add-expenses only trusts a name it finds among the users.
        paidBy: z.string().trim().min(1).nullish(),
      }),
    ),
    // Optional so replies for other intents may leave it out. Checked against the runtime's IANA list
    // by the handler, which answers an unknown name instead of retrying the fallback model.
    timezone: z.string().trim().min(1).nullish(),
    // Optional so replies for other intents may leave it out.
    budget: z
      .object({
        amount: z.number().min(0).max(999_999_999.99).multipleOf(0.01),
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/)
          .nullable(),
        month: z.number().int().min(1).max(12).nullable(),
        year: z.number().int().min(2000).max(2100).nullable(),
      })
      .nullish(),
    // Optional so replies for other intents may leave it out. Only the fields the message changes.
    changes: editChangesSchema.nullish(),
    // Optional: only balance and summary questions about a named month or day fill it.
    period: z
      .object({
        month: z
          .string()
          .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
          .nullish(),
        day: z.iso.date().nullish(),
      })
      .nullish(),
    // Optional: only edits and deletes that do not reply to a confirmation pick their expense here.
    target: z
      .object({ expenseId: z.number().int().nullable(), candidateIds: z.array(z.number().int()) })
      .nullish(),
    // Optional so replies for other intents may leave it out. Shares are whole percentages.
    split: z
      .object({
        shares: z
          .array(
            z.object({
              person: z.string().trim().min(1).nullable(),
              percent: z.number().int().min(0).max(100),
            }),
          )
          .max(10),
        month: z.number().int().min(1).max(12).nullable(),
        year: z.number().int().min(2000).max(2100).nullable(),
      })
      .nullish(),
    // Optional: only a GET_SUMMARY about one category or one person narrows it here.
    summaryFilter: z
      .object({ category: z.enum(CATEGORIES).nullable(), person: z.string().nullable() })
      .nullish(),
  })
  // A reply whose items contradict its intent is as wrong as an invalid one, so it goes to the fallback.
  .refine(({ intent, items }) => (intent === 'ADD_EXPENSE') === items.length > 0, {
    message: 'ADD_EXPENSE needs at least one item; other intents need none',
  })
  .refine(({ intent, timezone }) => (intent === 'SET_TIMEZONE') === (timezone != null), {
    message: 'SET_TIMEZONE needs a timezone; other intents need none',
  })
  .refine(({ intent, budget }) => (intent === 'SET_BUDGET') === (budget != null), {
    message: 'SET_BUDGET needs a budget; other intents need none',
  })
  .refine(({ intent, changes }) => (intent === 'EDIT_EXPENSE') === (changes != null), {
    message: 'EDIT_EXPENSE needs changes; other intents need none',
  })
  .refine(({ intent, split }) => (intent === 'SET_SPLIT') === (split != null), {
    message: 'SET_SPLIT needs a split; other intents need none',
  })

export type Classification = z.infer<typeof classificationSchema>

type ClassifyInput = {
  text: string
  now: Date
  /** IANA name of the group's timezone, so relative dates ('yesterday', 'friday') resolve locally. */
  timezone: string
  /** The expense the message replies to, so a relative edit ('got 10 back') resolves to a new amount. */
  linkedExpense?: { amount: string; currency: string; category: string; description: string }
  /** The author's latest expenses, so an edit or delete that is not a reply can name its target. */
  recentExpenses?: RecentExpense[]
  /** The stored names of the group's users, so an item paid by the other one names them. */
  users?: string[]
}

export type RecentExpense = {
  id: number
  date: string
  description: string
  amount: string
  currency: string
}

const INSTRUCTIONS = `You read messages a couple sends to their travel expense bot and classify them.

Intents:
- ADD_EXPENSE: the message reports money spent. List every expense in items, one per amount.
- EDIT_EXPENSE: explicitly corrects an expense already logged: a reply to its confirmation, or words like 'na verdade', 'corrige', 'era', 'foi X e não Y', 'muda'. A message that just reports money spent is ADD_EXPENSE, even when it resembles a recent expense (a second uber, dinner or stay at the same place is a new expense).
- DELETE_EXPENSE: asks to remove an expense, or says it was fully refunded (a partial refund is EDIT_EXPENSE).
- SET_BUDGET: sets the monthly budget.
- SET_TIMEZONE: says where they are now or which timezone to use.
- GET_TIMEZONE: asks which timezone is set or what time it is for the bot.
- GET_BALANCE: asks how much is left to spend.
- GET_SUMMARY: asks for totals or a summary, also of one category or one person ('how much did we spend on food', 'how much did Ana spend').
- LIST_EXPENSES: asks which expenses were logged lately.
- SET_SPLIT: sets how much of the expenses each person pays ('eu pago 70% e a Duda 30%', 'divisão 70/30').
- GET_SPLIT: asks which split is set ('qual a divisão?').
- WHO_PAYS: asks who should pay next ('quem paga?', 'quem paga agora?'). A message saying who paid an expense is ADD_EXPENSE.
- HELP: asks what the bot can do.
- NONE: anything else.

items is empty unless the intent is ADD_EXPENSE. For each item:
- amount: the number as stated, with at most two decimals, including 0 or a negative sign when the message writes them. null when the message states no amount ('took an uber'), and only then. Never guess it.
- currency: the ISO 4217 code only when the message states it ('reais' is BRL, '€' is EUR, 'US$', 'U$' or 'dólares' is USD, '£' or 'libras' is GBP). A currency symbol or name counts wherever it sits in the message ('US$ 12', '12 US$', '6 libras'). When no currency is stated, or only a bare '$' which many currencies use (ARS, CLP, COP, MXN, UYU, USD), use null. Never guess it.
- category: one of ${CATEGORIES.join(', ')}. Use other when in doubt.
- description: a few words from the message describing the item, in the message's language. Never include the amount, the currency or the date. When nothing else describes the item, use an emoji or word the message gives, or the category's name in Portuguese.
- date: YYYY-MM-DD when the message names the day the money was spent ('yesterday', 'on friday', 'March 3'), counted from Today. A bare weekday means its most recent occurrence, today included. null when the message names no such day, which means now. Days of a stay or a flight are not this date.
- usageStart, usageEnd: YYYY-MM-DD days the expense is used, only when the message gives them. A stay (hotel, Airbnb, hostel) has usageStart = check-in and usageEnd = check-out. A flight has usageStart = the outbound day and usageEnd = the return day of a round trip, or the day the message says they leave the destination ('ficamos até 10/04'); usageEnd is null when it gives neither. When a message lists the outbound and the return flights as separate items, the outbound flight's usageEnd is the return flight's day. Dates are day/month ('20/04' is April 20); without a year, usageStart is the occurrence closest to Today and usageEnd the first occurrence on or after usageStart, so '28/12 to 05/01' crosses into the next year. The days and months are kept exactly as written, even when the end comes before the start ('28/12 to 22/12' stays 28/12 and 22/12). null when the message gives no usage days.
- periodVague: true only when the message hints at a usage period without giving its days ('Airbnb in April', 'hotel next week'); otherwise false.
- flight: true only when the item is an air ticket itself ('passagem', 'voo', an airline ticket), one way or round trip; false for buses, trains, ferries and rides, and for flight extras (baggage, seat, travel insurance, fees).
- duration: only for a flight whose message says how long they stay instead of the day they leave ('vamos ficar uns 3 meses', '40 dias', 'duas semanas'): count and unit (day, week, month or year). null otherwise; never compute an end date from it.
- perNight: true when the amount is a price per night ('300 euros por noite', '80/noite', 'a diária'); then amount is that nightly price, and the description never includes 'por noite' or the period. Otherwise false.
- paidBy: when the message says another person paid ('Duda paid for dinner'), that person's name exactly as written in Group members, mapping a nickname or short name to the listed name it stands for. null when the sender paid, no payer is named, or the payer is not one of the Group members.

timezone is null unless the intent is SET_TIMEZONE. Then it is the IANA name for the place or zone the message gives ('Lisbon' is Europe/Lisbon, 'Bogotá' is America/Bogota). For a country with several zones, use the zone of its capital.

budget is null unless the intent is SET_BUDGET. Then:
- amount: the monthly amount ('15 mil' is 15000), with at most two decimals; 0 when the message says zero.
- currency: the ISO 4217 code only when the message states it, else null.
- month: 1 to 12 when the message names the month the budget starts ('from January on' is 1), else null.
- year: only when the message states the year, else null. Never infer it.

split is null unless the intent is SET_SPLIT. Then:
- shares: one entry per percentage the message states, in its order. person is the name from Group members it belongs to, written exactly as listed (a nickname or short form counts), '${SENDER_PAID}' when it is the sender's ('eu pago 70%'), or null when the message does not say whose it is ('divisão 70/30'). percent is the whole number stated.
- month: 1 to 12 when the message names the month the split starts ('a partir de janeiro' is 1), else null.
- year: only when the message states the year, else null. Never infer it.

changes is null unless the intent is EDIT_EXPENSE. Then it holds only the fields the message changes, each with the same meaning as in items; leave out the others:
- amount: the new total. Leave it out for a partial refund.
- refundAmount: the amount given back in a partial refund ('got 10 back'), in the expense's currency.
- currency, category, description, date, usageStart, usageEnd: as for items. For a flight, usageStart is the new outbound day and usageEnd the new day they leave the destination ('na verdade ficamos até 22/02').
- duration: a new length of the stay counted from its start ('ficamos 2 meses'), as for items; then leave usageEnd out.
- correctedBrlAmount: the amount in reais actually charged, when the message gives it for an expense in another currency ('actually it was 132 reais' replying to a EUR expense). Then leave currency out, and leave amount out unless the message also gives a new amount in the expense's own currency ('it was 20 euros, 110 reais on the card').
- paidBy: only when the message corrects who paid. The payer's name as for items ('Duda paid that one'), or '${SENDER_PAID}' when the sender says they paid it ('I paid', 'eu paguei').

period is null unless the intent is GET_BALANCE or GET_SUMMARY and the message names a month or a day other than 'this month' (for GET_SUMMARY a day named 'today' counts too). Then:
- month: YYYY-MM of the month the message names ('janeiro', 'next month'). Without a year, the occurrence closest to Today. null when it names only a day.
- day: YYYY-MM-DD of the specific day the message names ('no dia 24', 'tomorrow'); without a month or year, the occurrence closest to Today. Only for GET_BALANCE or GET_SUMMARY; else null.

target is null unless the intent is EDIT_EXPENSE or DELETE_EXPENSE and Recent expenses are listed. Then:
- expenseId: the id of the one listed expense the message refers to, or null when none or several could fit.
- candidateIds: the ids of the listed expenses that could fit when expenseId is null, else empty.

summaryFilter is null unless the intent is GET_SUMMARY. Then:
- category: the one category the question is about, else null.
- person: the one name from Group members the question is about, written exactly as listed (a nickname or short form counts), else null.`

/**
 * Classifies a message and extracts its expense items. Tries the primary model, then the fallback once
 * when the primary throws, times out or returns something the schema rejects. Rejects when both fail.
 */
export function createClassifier({
  primary,
  fallback,
  // ponytail: two calls at 4 s each stay inside the 10 s budget for logging an expense.
  timeoutMs = 4000,
}: {
  primary: LanguageModel
  fallback: LanguageModel
  timeoutMs?: number
}) {
  async function run(
    model: LanguageModel,
    { text, now, timezone, linkedExpense, recentExpenses, users }: ClassifyInput,
  ) {
    const { output } = await generateText({
      model,
      output: Output.object({ schema: classificationSchema }),
      instructions: INSTRUCTIONS,
      prompt: [
        `Today: ${localDay(now, timezone)} (${weekday(now, timezone)}) in ${timezone}`,
        ...(users?.length ? [`Group members: ${users.join(', ')}`] : []),
        ...(linkedExpense
          ? [
              `Replying to expense: ${linkedExpense.amount} ${linkedExpense.currency}, ${linkedExpense.category}, ${linkedExpense.description}`,
            ]
          : []),
        ...(recentExpenses?.length
          ? [
              'Recent expenses:',
              ...recentExpenses.map(
                (e) => `#${e.id} ${e.date} ${e.description} ${e.amount} ${e.currency}`,
              ),
            ]
          : []),
        `Message: ${text}`,
      ].join('\n'),
      // The timeout covers retries too; failing fast leaves time for the fallback.
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(timeoutMs),
    })
    return output
  }

  return {
    async classify(input: ClassifyInput): Promise<Classification> {
      let output: Classification
      try {
        output = await run(primary, input)
      } catch (error) {
        // Name and message only: a schema failure carries the model's raw text, which quotes the message.
        const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
        console.error(`classify: primary model failed, trying the fallback (${reason})`)
        output = await run(fallback, input)
      }
      return withUpcomingPeriods(output, input)
    },
  }
}

/**
 * Whether the text writes the year of `day` ('2026', '14/02/26') or says 'ano passado'/'last year'.
 * ponytail: an amount equal to that year ('2026 reais') also counts; any other amount does not.
 */
function statesYear(text: string, day: string) {
  const year = day.slice(0, 4)
  return new RegExp(
    String.raw`(?<!\d)${year}(?!\d)|\d/\d{1,2}/${year.slice(2)}(?!\d)|\bano passado\b|\blast year\b`,
    'i',
  ).test(text)
}

/**
 * Models often put a yearless period in Today's year even when that lands in a closed month ('14/02 a
 * 14/03' sent in December). Such a period moves to the next year when that occurrence is closer to
 * Today, so a stay booked ahead is saved and a late log of last month is still refused as closed.
 */
function withUpcomingPeriods(output: Classification, { text, now, timezone }: ClassifyInput) {
  const today = localDay(now, timezone)
  const upcoming = <T extends { usageStart?: string | null; usageEnd?: string | null }>(
    period: T,
  ): T => {
    const { usageStart, usageEnd } = period
    if (!usageStart || monthOf(usageStart) >= monthOf(today)) return period
    if (statesYear(text, usageStart)) return period
    const start = nextYear(usageStart)
    const end = usageEnd ? nextYear(usageEnd) : undefined
    if (!start || (usageEnd && !end)) return period
    if (dayDistance(start, today) >= dayDistance(usageStart, today)) return period
    return { ...period, usageStart: start, ...(end ? { usageEnd: end } : {}) }
  }
  return {
    ...output,
    items: output.items.map(upcoming),
    ...(output.changes ? { changes: upcoming(output.changes) } : {}),
  }
}

/** The same day one year later, or undefined when that year lacks it (29/02). */
function nextYear(day: string) {
  const next = `${Number(day.slice(0, 4)) + 1}${day.slice(4)}`
  return z.iso.date().safeParse(next).success ? next : undefined
}

function dayDistance(a: string, b: string) {
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`))
}

function weekday(instant: Date, timezone: string) {
  return new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: timezone }).format(instant)
}
