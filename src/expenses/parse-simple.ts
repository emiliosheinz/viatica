import type { Category } from './categories.ts'

/** Words people use for a currency, lowercase and without accents, mapped to the ISO code. */
export const CURRENCY_ALIASES: Record<string, 'BRL' | 'EUR' | 'USD'> = {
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
  dolar: 'USD',
  dolares: 'USD',
  dollar: 'USD',
  dollars: 'USD',
}

/** The ISO code a word names ('Reais', 'dólares', '€'), or undefined when it names none. */
export function parseCurrency(word: string) {
  return CURRENCY_ALIASES[normalize(word)]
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

// A date in the message needs the LLM to read it.
const DATE_WORDS = new Set([
  'hoje',
  'ontem',
  'anteontem',
  'amanha',
  'today',
  'yesterday',
  'tomorrow',
])

const AMOUNT = /^\d+(?:[.,]\d{1,2})?$/

export type SimpleExpense = {
  amount: number
  currency: 'BRL' | 'EUR' | 'USD'
  category: Category
  description: string
}

/**
 * Reads '<amount> <currency> <description>' or '<description> <amount> <currency>', e.g. '25 eur lunch'
 * or 'almoço 32,50 reais'. Returns null for anything it cannot read with confidence (free text,
 * several amounts, a missing currency, a date, a description with no known or with conflicting
 * category keywords), so the message falls through to the LLM.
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

  const normalized = descriptionWords.map(normalize)
  if (normalized.some((word) => /\d/.test(word) || DATE_WORDS.has(word))) return null

  const categories = new Set(normalized.flatMap((word) => CATEGORY_KEYWORDS[word] ?? []))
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
