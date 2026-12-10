import type { Category } from './categories.ts'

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
const DATE_SEPARATOR = /^\s*(?:a|ate|to|-|–)\s*$/

/** The 'YYYY-MM-DD' of a calendar day, or undefined when the day does not exist (31/02). */
function isoDay(year: number, month: number, day: number) {
  const time = Date.UTC(year, month - 1, day)
  const iso = new Date(time).toISOString().slice(0, 10)
  const [y, m, d] = iso.split('-').map(Number)
  return y === year && m === month && d === day ? iso : undefined
}

const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000

/**
 * The usage period a reply names ('20/04 a 30/04', '20/04', '28/12/2026 - 05/01/2027'), resolved
 * against `today` ('YYYY-MM-DD'): a yearless start is its occurrence closest to `today` and a yearless
 * end the first occurrence on or after the start. Undefined when it names no dates, a day that does
 * not exist, or an end before the start.
 */
export function parseDatesReply(text: string, today: string) {
  const dates = [...text.matchAll(DATE)]
  const [first, second] = dates
  if (!first || dates.length > 2) return undefined
  if (
    second &&
    !DATE_SEPARATOR.test(normalize(text.slice(first.index + first[0].length, second.index)))
  ) {
    return undefined
  }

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
  voo: 'transport',
  gasolina: 'transport',
  bus: 'transport',
  train: 'transport',
  flight: 'transport',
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
