import { CATEGORY_LABELS_PT, type Category } from './categories.ts'

/** The fields of a stored expense that a confirmation line shows. Amounts are decimal strings. */
export type ReplyRow = {
  originalAmount: string
  originalCurrency: string
  baseAmount: string | null
  conversionStatus: 'converted' | 'pending'
  category: Category
  description: string
  /** The usage day or period ('09/12', '20/12 a 25/12') shown after the description when it is not today. */
  period?: string
  /** The name the expense was recorded under, shown only when it is not the sender. */
  paidBy?: string
  /** The amount label before an edit that changed the amount or currency, shown as '(antes: ...)'. */
  before?: string
}

export const HELP = [
  'Gastos: escreva do seu jeito, ex.: 25 eur almoço (sem moeda eu pergunto)',
  `Categorias: ${Object.values(CATEGORY_LABELS_PT).join(', ')}`,
  'Vários gastos: almoço 50 reais e uber 20 reais',
  'Hospedagem: Airbnb 800 eur de 20/04 a 25/04',
  'Voos: passagem 1200 reais dia 15/01, ficamos 3 meses',
  'Orçamento: nosso orçamento é 15 mil a partir de janeiro',
  'Saldo: quanto sobra hoje?',
  'Resumo: resumo do mês',
  'Divisão: eu pago 70% e a Duda 30% · quem paga?',
  'Corrigir: responda à confirmação (ex.: na verdade foi 20) ou edite a mensagem',
  'Apagar: apaga o almoço (eu peço confirmação: sim ou não)',
  'Fuso: estou em Lisboa',
].join('\n')

export const TIMEZONE_NOT_RECOGNIZED =
  'Não reconheci esse fuso horário. Envie uma cidade ou um fuso, por exemplo: Lisboa ou Europe/Lisbon.'

const clock = (timezone: string) =>
  new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: timezone })

/** 'Fuso horário definido: Europe/Lisbon (14:05 agora).' with the time at `now` in that zone. */
export function timezoneSetReply(timezone: string, now: Date) {
  return `Fuso horário definido: ${timezone} (${clock(timezone).format(now)} agora).`
}

/** 'Fuso horário: Europe/Lisbon (14:05 agora).' with the time at `now` in that zone. */
export function timezoneReply(timezone: string, now: Date) {
  return `Fuso horário: ${timezone} (${clock(timezone).format(now)} agora).`
}

export const CURRENCY_NOT_UNDERSTOOD =
  'Não entendi a moeda. Responda com o nome ou o código, ex.: pesos argentinos ou ARS.'

export const QUESTION_EXPIRED = 'Essa pergunta expirou. Envie o gasto de novo, ex.: táxi 30 reais.'

export const REQUEST_EXPIRED = 'Essa pergunta expirou. Envie o pedido de novo.'

export const DATES_QUESTION = 'Quais datas? Ex.: 20/04 a 20/05'

export const DATES_NOT_UNDERSTOOD = 'Não entendi as datas. Ex.: 20/04 a 20/05'

export const STAY_QUESTION = 'Até quando vocês ficam? Ex.: 3 meses ou até 10/04'

export const FLIGHT_QUESTION = 'Quando é o voo e até quando vocês ficam? Ex.: 15/01, 3 meses'

export const STAY_NOT_UNDERSTOOD =
  'Pode ser uma estimativa, dá para corrigir depois. Ex.: 3 meses ou até 10/04'

export const FLIGHT_NOT_UNDERSTOOD =
  'Pode ser uma estimativa, dá para corrigir depois. Ex.: 15/01, 3 meses'

export const AMOUNT_MISSING =
  'Faltou o valor. Envie o gasto de novo com o valor, ex.: uber 25 reais.'

export const AMOUNT_NOT_POSITIVE = 'O valor precisa ser maior que zero.'

export const AMOUNT_NEGATIVE = `${AMOUNT_NOT_POSITIVE} Para um reembolso, responda à confirmação do gasto com o valor devolvido.`

export const NOT_UNDERSTOOD = 'Não entendi. Pode reformular? Envie /help para ver exemplos.'

const money = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** A decimal string in Brazilian notation ('15000.5' -> '15.000,50'). */
export const formatAmount = (amount: string) => money.format(Number(amount))

function confirmationLine(row: ReplyRow, verb: string): string {
  const label = CATEGORY_LABELS_PT[row.category]
  const description = row.period ? `${row.description} · ${row.period}` : row.description
  const suffix =
    (row.paidBy ? ` · pago por ${row.paidBy}` : '') + (row.before ? ` (antes: ${row.before})` : '')
  if (row.originalCurrency === 'BRL') {
    return `${verb}: R$ ${formatAmount(row.originalAmount)} · ${label} · ${description}${suffix}`
  }
  const brl =
    row.conversionStatus === 'converted' && row.baseAmount !== null
      ? `R$ ${formatAmount(row.baseAmount)}`
      : 'conversão pendente'
  return `${verb}: ${formatAmount(row.originalAmount)} ${row.originalCurrency} · ${label} · ${description} · ${brl}${suffix}`
}

/** One `Registrado:` line (or `verb`) per stored row, in the order given. */
export function buildConfirmation(rows: ReplyRow[], verb = 'Registrado'): string {
  return rows.map((row) => confirmationLine(row, verb)).join('\n')
}

export const EXPENSE_MONTH_CLOSED = 'Esse gasto é de um mês já fechado e não pode ser alterado.'
export const NEW_EXPENSE_MONTH_CLOSED =
  'Esse gasto é de um mês já fechado, então não registrei nada.'

/** A numbered list of the expenses to pick from, each with its amount and first usage day; a delete may pick several. */
export function chooseExpenseQuestion(
  rows: (Pick<ReplyRow, 'originalAmount' | 'originalCurrency' | 'description'> & {
    usageStart: string
  })[],
  action: 'edit' | 'delete' = 'edit',
) {
  const lines = rows.map(
    (row, i) => `${i + 1}. ${row.description} (${amountLabel(row)}) em ${dayLabel(row.usageStart)}`,
  )
  const answer =
    action === 'delete'
      ? 'Responda com o número (ou vários, ex.: 1 e 2).'
      : 'Responda com o número.'
  return ['Qual gasto?', ...lines, answer].join('\n')
}

/**
 * 'Últimos gastos:' then one '09/12 · jantar · R$ 60,00' line per expense, in the order given.
 * A stay shows '28/12 a 22/01' as its day; a row with `paidBy` ends with ' · pago por <name>'.
 */
export function latestExpensesReply(
  rows: (Pick<ReplyRow, 'originalAmount' | 'originalCurrency' | 'description' | 'paidBy'> & {
    usageStart: string
    usageEnd?: string
  })[],
) {
  if (rows.length === 0) return 'Nenhum gasto registrado.'
  const lines = rows.map((row) => {
    const days =
      row.usageEnd && row.usageEnd !== row.usageStart
        ? `${dayLabel(row.usageStart)} a ${dayLabel(row.usageEnd)}`
        : dayLabel(row.usageStart)
    const payer = row.paidBy ? ` · pago por ${row.paidBy}` : ''
    return `${days} · ${row.description} · ${amountLabel(row)}${payer}`
  })
  return ['Últimos gastos:', ...lines].join('\n')
}

/** 'YYYY-MM-DD' as 'DD/MM'. */
const dayLabel = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`

/** 'R$ 15,00' for BRL, '12,00 EUR' for other currencies. */
export function amountLabel(row: Pick<ReplyRow, 'originalAmount' | 'originalCurrency'>) {
  return row.originalCurrency === 'BRL'
    ? `R$ ${formatAmount(row.originalAmount)}`
    : `${formatAmount(row.originalAmount)} ${row.originalCurrency}`
}

const listFormat = new Intl.ListFormat('pt-BR', { type: 'conjunction' })
const plainNumber = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 })

/** 'Qual moeda de uber (20) e táxi (30,5)? Reais, euros, dólares…' naming the items without a currency. */
export function currencyQuestion(items: { description: string; amount: number | null }[]) {
  const list = listFormat.format(
    items.map((item) => `${item.description} (${plainNumber.format(item.amount ?? 0)})`),
  )
  return `Qual moeda de ${list}? Reais, euros, dólares…`
}

/** 'Apagar almoço (R$ 15,00)? Responda sim ou não.' with the BRL amount, or the original one for foreign expenses; several expenses are listed in one question. */
export function deleteQuestion(
  rows: Pick<ReplyRow, 'originalAmount' | 'originalCurrency' | 'description'>[],
) {
  const list = listFormat.format(rows.map((row) => `${row.description} (${amountLabel(row)})`))
  return `Apagar ${list}? Responda sim ou não.`
}

/** Prefix of the delete question asked when an edited message no longer reads as an expense. */
export const EDITED_NO_EXPENSE = 'A mensagem não tem mais um gasto.'

export const DELETE_ANSWER_UNCLEAR = 'Responda sim ou não.'

export const EXPENSE_DELETED = 'Gasto apagado.'

/** 'Apagado: lanche (R$ 15,00)'. */
export function deletedLine(
  row: Pick<ReplyRow, 'originalAmount' | 'originalCurrency' | 'description'>,
) {
  return `Apagado: ${row.description} (${amountLabel(row)})`
}

/** Asks again for a number within the choices of a 'which expense' question. */
export const chooseOutOfRange = (count: number) => `Responda com um número de 1 a ${count}.`

export const EXPENSE_KEPT = 'Ok, o gasto foi mantido.'

export const EXPENSE_NOT_FOUND = 'Não encontrei esse gasto entre os seus últimos.'

export const EDIT_NOT_APPLIED =
  'Não consegui aplicar essa edição. Responda à confirmação do gasto com a correção ou envie uma nova mensagem.'

const expenseCount = (n: number) => `${n} ${n === 1 ? 'gasto' : 'gastos'}`

/** Explains that an edited message now reads as another number of expenses than it registered. */
export const editCountChanged = (registered: number, now: number) =>
  `Essa mensagem registrou ${expenseCount(registered)} e agora tem ${now}. Não sei qual mudou: para apagar um, escreva apaga o <gasto>; para corrigir, responda à confirmação dele.`
