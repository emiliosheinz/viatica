import { CATEGORY_LABELS_PT, type Category } from './categories.ts'

/** The fields of a stored expense that a confirmation line shows. Amounts are decimal strings. */
export type ReplyRow = {
  originalAmount: string
  originalCurrency: string
  baseAmount: string | null
  conversionStatus: 'converted' | 'pending'
  category: Category
  description: string
}

export const HELP = [
  'Envie o gasto em linguagem natural, com valor e moeda.',
  `Categorias: ${Object.values(CATEGORY_LABELS_PT).join(', ')}`,
  'Exemplo: 25 eur almoço',
].join('\n')

export const CURRENCY_QUESTION = 'Qual moeda? Reais, euros, dólares…'

const money = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** A decimal string in Brazilian notation ('15000.5' -> '15.000,50'). */
export const formatAmount = (amount: string) => money.format(Number(amount))

function confirmationLine(row: ReplyRow): string {
  const label = CATEGORY_LABELS_PT[row.category]
  if (row.originalCurrency === 'BRL') {
    return `Registrado: R$ ${formatAmount(row.originalAmount)} · ${label} · ${row.description}`
  }
  const brl =
    row.conversionStatus === 'converted' && row.baseAmount !== null
      ? `R$ ${formatAmount(row.baseAmount)}`
      : 'conversão pendente'
  return `Registrado: ${formatAmount(row.originalAmount)} ${row.originalCurrency} · ${label} · ${row.description} · ${brl}`
}

/** One `Registrado:` line per stored row, in the order given. */
export function buildConfirmation(rows: ReplyRow[]): string {
  return rows.map(confirmationLine).join('\n')
}
