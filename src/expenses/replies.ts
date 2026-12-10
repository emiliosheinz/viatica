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

export const TIMEZONE_NOT_RECOGNIZED =
  'Não reconheci esse fuso horário. Envie uma cidade ou um fuso, por exemplo: Lisboa ou Europe/Lisbon.'

const clock = (timezone: string) =>
  new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: timezone })

/** 'Fuso horário definido: Europe/Lisbon (14:05 agora).' with the time at `now` in that zone. */
export function timezoneSetReply(timezone: string, now: Date) {
  return `Fuso horário definido: ${timezone} (${clock(timezone).format(now)} agora).`
}

export const CURRENCY_QUESTION = 'Qual moeda? Reais, euros, dólares…'

export const DATES_QUESTION = 'Quais datas? Ex.: 20/04 a 20/05'

const money = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** A decimal string in Brazilian notation ('15000.5' -> '15.000,50'). */
export const formatAmount = (amount: string) => money.format(Number(amount))

function confirmationLine(row: ReplyRow, verb: string): string {
  const label = CATEGORY_LABELS_PT[row.category]
  if (row.originalCurrency === 'BRL') {
    return `${verb}: R$ ${formatAmount(row.originalAmount)} · ${label} · ${row.description}`
  }
  const brl =
    row.conversionStatus === 'converted' && row.baseAmount !== null
      ? `R$ ${formatAmount(row.baseAmount)}`
      : 'conversão pendente'
  return `${verb}: ${formatAmount(row.originalAmount)} ${row.originalCurrency} · ${label} · ${row.description} · ${brl}`
}

/** One `Registrado:` line (or `verb`) per stored row, in the order given. */
export function buildConfirmation(rows: ReplyRow[], verb = 'Registrado'): string {
  return rows.map((row) => confirmationLine(row, verb)).join('\n')
}

export const EXPENSE_MONTH_CLOSED = 'Esse gasto é de um mês já fechado e não pode ser alterado.'

/** A numbered list of the expenses to pick from, each with its amount and first usage day. */
export function chooseExpenseQuestion(
  rows: (Pick<ReplyRow, 'originalAmount' | 'originalCurrency' | 'description'> & {
    usageStart: string
  })[],
) {
  const lines = rows.map(
    (row, i) => `${i + 1}. ${row.description} (${amountLabel(row)}) em ${dayLabel(row.usageStart)}`,
  )
  return ['Qual gasto?', ...lines, 'Responda com o número.'].join('\n')
}

/** 'Últimos gastos:' then one '09/12 · jantar · R$ 60,00' line per expense, in the order given. */
export function latestExpensesReply(
  rows: (Pick<ReplyRow, 'originalAmount' | 'originalCurrency' | 'description'> & {
    usageStart: string
  })[],
) {
  if (rows.length === 0) return 'Nenhum gasto registrado.'
  const lines = rows.map(
    (row) => `${dayLabel(row.usageStart)} · ${row.description} · ${amountLabel(row)}`,
  )
  return ['Últimos gastos:', ...lines].join('\n')
}

/** 'YYYY-MM-DD' as 'DD/MM'. */
const dayLabel = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`

function amountLabel(row: Pick<ReplyRow, 'originalAmount' | 'originalCurrency'>) {
  return row.originalCurrency === 'BRL'
    ? `R$ ${formatAmount(row.originalAmount)}`
    : `${formatAmount(row.originalAmount)} ${row.originalCurrency}`
}

/** 'Apagar almoço (R$ 15,00)? Responda sim ou não.' with the BRL amount, or the original one for foreign expenses. */
export function deleteQuestion(
  row: Pick<ReplyRow, 'originalAmount' | 'originalCurrency' | 'description'>,
) {
  return `Apagar ${row.description} (${amountLabel(row)})? Responda sim ou não.`
}

export const DELETE_ANSWER_UNCLEAR = 'Responda sim ou não.'

export const EXPENSE_DELETED = 'Gasto apagado.'

export const EXPENSE_KEPT = 'Ok, o gasto foi mantido.'

export const EXPENSE_NOT_FOUND = 'Não encontrei esse gasto entre os seus últimos.'

export const EDIT_NOT_APPLIED =
  'Não consegui aplicar essa edição. Responda à confirmação do gasto com a correção ou envie uma nova mensagem.'
