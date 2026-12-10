import type { Category } from './categories.ts'
import { type Duration, stayEnd } from './stay.ts'

/** Words people use for a currency, lowercase and without accents, mapped to the ISO code. */
export const CURRENCY_ALIASES: Record<string, string> = {
  brl: 'BRL',
  r$: 'BRL',
  real: 'BRL',
  reais: 'BRL',
  eur: 'EUR',
  '€': 'EUR',
  euro: 'EUR',
  euros: 'EUR',
  usd: 'USD',
  us$: 'USD',
  u$: 'USD',
  u$s: 'USD',
  us$s: 'USD',
  dolar: 'USD',
  dolares: 'USD',
  dollar: 'USD',
  dollars: 'USD',
  gbp: 'GBP',
  '£': 'GBP',
  libra: 'GBP',
  libras: 'GBP',
  pound: 'GBP',
  pounds: 'GBP',
  iene: 'JPY',
  ienes: 'JPY',
  yen: 'JPY',
  dong: 'VND',
  baht: 'THB',
}

/** The ISO code a word names ('Reais', 'dólares', '€'), or undefined when it names none. */
export function parseCurrency(word: string) {
  return CURRENCY_ALIASES[normalize(word)]
}

const ISO_CURRENCIES = new Set(Intl.supportedValuesOf('currency'))

/** true for a yes ('sim', 'yes'), false for a no ('não', 'no'), undefined for anything else. */
export function parseYesNo(text: string) {
  const answer = normalize(text.trim()).replace(/[.!]+$/, '')
  if (answer === 'sim' || answer === 'yes') return true
  if (answer === 'nao' || answer === 'no') return false
  return undefined
}

/**
 * The one currency a reply names ('euros', 'em reais!', 'ARS'), or undefined when it names none or
 * several. A reply with a number is an expense of its own ('café 5 euros'), not an answer.
 */
export function parseCurrencyReply(text: string) {
  if (/\d/.test(text)) return undefined
  const named = new Set<string | undefined>(text.split(/[\s,.;:!?]+/).map(parseCurrencyWord))
  named.delete(undefined)
  const [currency] = named
  return named.size === 1 ? currency : undefined
}

// Uppercase only: lowercase words like 'top' or 'all' are also ISO codes.
function parseCurrencyWord(word: string) {
  return (
    parseCurrency(word) ?? (/^[A-Z]{3}$/.test(word) && ISO_CURRENCIES.has(word) ? word : undefined)
  )
}

const DATE = /(?<!\d)(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?(?!\d|\/\d)/g
const SEPARATOR = String.raw`\s*(?:a|ao|ate|to|-|–)(?:\s+o)?(?:\s+dia)?\s*`
const DATE_SEPARATOR = new RegExp(`^${SEPARATOR}$`)
const MONTHS = [
  'janeiro',
  'fevereiro',
  'marco',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
]
// '1 de fevereiro', '1 fev de 2027'
const NAMED_DATE = /(?<!\d)(\d{1,2})(?:\s+de)?\s+([a-z]+)(?:(?:\s+de)?\s+(\d{4}))?/g
// '1 a 28/02': the start day borrows the end's month and year.
const SHARED_MONTH = new RegExp(
  String.raw`(?<![\d/])(\d{1,2})${SEPARATOR}(\d{1,2})\/(\d{1,2})(\/\d{4})?`,
  'g',
)

/**
 * The two numeric dates the text writes when exactly two are joined by a range separator ('28/12 a
 * 22/12'), as day and month; undefined for any other text, so dates of separate items are not a range.
 */
export function statedDateRange(text: string) {
  const [first, second, ...rest] = [...text.matchAll(DATE)]
  if (!first || !second || rest.length > 0) return undefined
  if (!DATE_SEPARATOR.test(normalize(text.slice(first.index + first[0].length, second.index)))) {
    return undefined
  }
  return [first, second].map((match) => ({ day: Number(match[1]), month: Number(match[2]) }))
}

/** A normalized reply with its spelled-out dates in numeric form: 'de 1 a 28 de fevereiro' -> 'de 1/2 a 28/2'. */
function numericDates(text: string) {
  return text
    .replace(NAMED_DATE, (match, day: string, word: string, year?: string) => {
      // The first three letters tell the months apart: 'fev', 'set'.
      const month = MONTHS.findIndex((name) => word.length >= 3 && name.startsWith(word)) + 1
      if (month === 0) return match
      return `${day}/${month}${year ? `/${year}` : ''}`
    })
    .replace(
      SHARED_MONTH,
      (_match, start: string, end: string, month: string, year = '') =>
        `${start}/${month}${year} a ${end}/${month}${year}`,
    )
}

/** The 'YYYY-MM-DD' of a calendar day, or undefined when the day does not exist (31/02). */
function isoDay(year: number, month: number, day: number) {
  const time = Date.UTC(year, month - 1, day)
  const iso = new Date(time).toISOString().slice(0, 10)
  const [y, m, d] = iso.split('-').map(Number)
  return y === year && m === month && d === day ? iso : undefined
}

/**
 * The first date the text writes that does not exist on the calendar ('31/02', '31 de fevereiro',
 * '31/04/2027'), as 'dd/mm'; undefined when every date exists. A yearless date counts as existing
 * when any year has it, so 29/02 is fine.
 */
export function impossibleDate(text: string) {
  for (const [, day = '', month = '', year] of numericDates(normalize(text)).matchAll(DATE)) {
    // '50/50', '7/24h' and '10/15 reais' are not dates at all.
    if (Number(day) < 1 || Number(day) > 31 || Number(month) < 1 || Number(month) > 12) continue
    // ponytail: 2024 stands for any yearless date, as the only leap year that can hold 29/02.
    if (isoDay(Number(year ?? 2024), Number(month), Number(day))) continue
    return `${day.padStart(2, '0')}/${month.padStart(2, '0')}`
  }
}

const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000

/**
 * The usage period a reply names ('20/04 a 30/04', '20/04', '28/12/2026 - 05/01/2027', 'de 1 a 28 de
 * fevereiro', '1 a 28/02'), resolved against `today` ('YYYY-MM-DD'): a yearless start is its
 * occurrence closest to `today` and a yearless end the first occurrence on or after the start. Undefined when it names no dates, a day that does
 * not exist, or an end before the start.
 */
export function parseDatesReply(reply: string, today: string) {
  const text = numericDates(normalize(reply))
  const dates = [...text.matchAll(DATE)]
  const [first, second] = dates
  if (!first || dates.length > 2) return undefined
  // A day left without a month ('1 de fevereiro a 28', '1 e 28/02') is a period read wrong, not a one-day stay.
  if (/\d/.test(text.replace(DATE, ''))) return undefined
  if (second && !DATE_SEPARATOR.test(text.slice(first.index + first[0].length, second.index))) {
    return undefined
  }

  if (second?.[3] && !first[3]) return periodInEndYear(first, second)

  const todayYear = Number(today.slice(0, 4))
  const start = resolveStart(first, today, todayYear)
  if (!start) return undefined
  if (!second) return { usageStart: start, usageEnd: start }

  const [, endDay, endMonth, endYear] = second
  const startYear = Number(start.slice(0, 4))
  const candidates = endYear
    ? [Number(endYear)]
    : [0, 1, 2, 3, 4].map((offset) => startYear + offset)
  const end = candidates
    .map((year) => isoDay(year, Number(endMonth), Number(endDay)))
    .find((day) => day !== undefined && day >= start)
  return end ? { usageStart: start, usageEnd: end } : undefined
}

const NUMBER_WORDS: Record<string, number> = {
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
  nove: 9,
  dez: 10,
  quinze: 15,
  vinte: 20,
  trinta: 30,
}
const DURATION =
  /(?<![\d/])(\d{1,3}|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|quinze|vinte|trinta)\s+(dias?|semanas?|mes|meses|anos?|days?|weeks?|months?|years?)\b/g
const DURATION_UNIT: Record<string, Duration['unit']> = {
  di: 'day',
  da: 'day',
  se: 'week',
  we: 'week',
  me: 'month',
  mo: 'month',
  an: 'year',
  ye: 'year',
}

/** The one stay length a normalized text writes ('3 meses', 'uma semana'); undefined for none or several. */
function readDuration(text: string): Duration | undefined {
  const found = [...text.matchAll(DURATION)]
  const [match] = found
  if (found.length !== 1 || !match) return undefined
  const [, amount = '', unit = ''] = match
  const count = NUMBER_WORDS[amount] ?? Number(amount)
  const kind = DURATION_UNIT[unit.slice(0, 2)]
  return kind ? { count, unit: kind } : undefined
}

/**
 * The stay a reply to the stay question names, as the flight's usage. With the outbound day known it
 * reads only the stay: a length ('3 meses', 'uns 2 meses', '40 dias') or the day they leave ('até
 * 10/04', '10/04', its first occurrence after the outbound day). Without it the reply must give both:
 * '15/01, 3 meses', '15/01 até 15/04', '15/01 a 15/04'. Undefined when the reply gives less, more, or
 * a stay that does not end after the outbound day.
 */
export function parseStayReply(reply: string, outbound: string | null, today: string) {
  const text = numericDates(normalize(reply))
  const dates = [...text.matchAll(DATE)]
  const duration = readDuration(text)
  // A number left outside the dates and the length ('3 a 4 meses') is a stay read wrong.
  if (/\d/.test(text.replace(DATE, '').replace(DURATION, ''))) return undefined
  const [first, second] = dates
  let usage: { usageStart: string; usageEnd: string } | undefined
  if (outbound) {
    if (dates.length + (duration ? 1 : 0) !== 1) return undefined
    const usageEnd = duration ? stayEnd(outbound, duration) : first && dayOnOrAfter(first, outbound)
    usage = usageEnd ? { usageStart: outbound, usageEnd } : undefined
  } else if (first && duration && !second) {
    const usageStart = resolveStart(first, today, Number(today.slice(0, 4)))
    usage = usageStart ? { usageStart, usageEnd: stayEnd(usageStart, duration) } : undefined
  } else if (second && !duration) {
    usage = parseDatesReply(reply, today)
  }
  return usage && usage.usageEnd > usage.usageStart ? usage : undefined
}

/** A date as its first occurrence on or after `from` ('YYYY-MM-DD'); its own year when it writes one. */
function dayOnOrAfter(match: RegExpMatchArray, from: string) {
  const [, day, month, year] = match
  if (year) return isoDay(Number(year), Number(month), Number(day))
  const fromYear = Number(from.slice(0, 4))
  return [fromYear, fromYear + 1, fromYear + 2, fromYear + 3, fromYear + 4]
    .map((candidate) => isoDay(candidate, Number(month), Number(day)))
    .find((candidate) => candidate !== undefined && candidate >= from)
}

/** A yearless start before an end with a year: the end's year, or the year before when the period crosses New Year. */
function periodInEndYear(first: RegExpMatchArray, second: RegExpMatchArray) {
  const [, startDay, startMonth] = first
  const [, endDay, endMonth, endYear] = second
  const end = isoDay(Number(endYear), Number(endMonth), Number(endDay))
  if (!end) return undefined
  const crossesNewYear =
    Number(startMonth) * 100 + Number(startDay) > Number(endMonth) * 100 + Number(endDay)
  const start = isoDay(
    Number(endYear) - (crossesNewYear ? 1 : 0),
    Number(startMonth),
    Number(startDay),
  )
  return start ? { usageStart: start, usageEnd: end } : undefined
}

function resolveStart(match: RegExpMatchArray, today: string, todayYear: number) {
  const [, day, month, year] = match
  if (year) return isoDay(Number(year), Number(month), Number(day))
  // On a tie the later year wins.
  return [todayYear - 1, todayYear, todayYear + 1]
    .map((candidate) => isoDay(candidate, Number(month), Number(day)))
    .filter((candidate) => candidate !== undefined)
    .sort(
      (a, b) =>
        Math.abs(dayNumber(a) - dayNumber(today)) - Math.abs(dayNumber(b) - dayNumber(today)) ||
        dayNumber(b) - dayNumber(a),
    )[0]
}

// ponytail: a short list for the common cases; anything else goes to the LLM, which knows every category.
const CATEGORY_KEYWORDS: Record<string, Category> = {
  almoco: 'food',
  jantar: 'food',
  cafe: 'food',
  lanche: 'food',
  restaurante: 'food',
  mercado: 'food',
  supermercado: 'food',
  padaria: 'food',
  comida: 'food',
  lunch: 'food',
  dinner: 'food',
  breakfast: 'food',
  coffee: 'food',
  restaurant: 'food',
  groceries: 'food',
  uber: 'transport',
  taxi: 'transport',
  metro: 'transport',
  onibus: 'transport',
  trem: 'transport',
  gasolina: 'transport',
  bus: 'transport',
  train: 'transport',
  hotel: 'lodging',
  hostel: 'lodging',
  aeroporto: 'transport',
  airport: 'transport',
  airbnb: 'lodging',
  pousada: 'lodging',
  hospedagem: 'lodging',
  museu: 'leisure',
  museum: 'leisure',
  cinema: 'leisure',
  ingresso: 'leisure',
  passeio: 'leisure',
  tour: 'leisure',
  roupa: 'shopping',
  roupas: 'shopping',
  clothes: 'shopping',
  presente: 'shopping',
  gift: 'shopping',
}

// Connectors allowed between keywords ('almoço no restaurante'). Any other word (a date, a
// second item, a second currency, a place) means the message needs the LLM.
const FILLER_WORDS = new Set([
  'com',
  'de',
  'do',
  'da',
  'no',
  'na',
  'em',
  'o',
  'a',
  'the',
  'at',
  'in',
])

// Up to 9 integer digits without a leading zero, and up to 2 decimals after '.' or ','.
const AMOUNT = /^(?:0|[1-9]\d{0,8})(?:[.,]\d{1,2})?$/

export type SimpleExpense = {
  amount: number
  currency: string
  category: Category
  description: string
}

/**
 * Reads '<amount> <currency> <description>' or '<description> <amount> <currency>', e.g. '25 eur lunch'
 * or 'almoço 32,50 reais', where the description is made only of category keywords and connectors.
 * Returns null for anything else (free text, several amounts, a missing currency, a date, an unknown
 * word, keywords of two categories), so the message falls through to the LLM.
 */
export function parseSimple(text: string): SimpleExpense | null {
  const words = text.trim().split(/\s+/)
  if (words.length < 3) return null

  const [first = '', second = ''] = words
  const [beforeLast = '', last = ''] = words.slice(-2)
  if (AMOUNT.test(first) && parseCurrency(second)) {
    return read(first, second, words.slice(2))
  }
  if (AMOUNT.test(beforeLast) && parseCurrency(last)) {
    return read(beforeLast, last, words.slice(0, -2))
  }
  return null
}

function read(amountWord: string, currencyWord: string, descriptionWords: string[]) {
  const amount = Number(amountWord.replace(',', '.'))
  const currency = parseCurrency(currencyWord)
  if (!(amount > 0) || !currency) return null

  const normalized = descriptionWords.map(normalize).filter((word) => !FILLER_WORDS.has(word))
  if (normalized.some((word) => !CATEGORY_KEYWORDS[word])) return null

  const categories = new Set(normalized.map((word) => CATEGORY_KEYWORDS[word]))
  const [category] = categories
  if (categories.size !== 1 || !category) return null

  return { amount, currency, category, description: descriptionWords.join(' ') }
}

function normalize(word: string) {
  return word
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
}
