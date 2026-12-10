import { describe, expect, it, vi } from 'vitest'
import type { NewExpense } from '../db/expenses.ts'
import type { PendingRequest } from '../db/pending-requests.ts'
import { parseCurrencyReply } from '../expenses/parse-simple.ts'
import type { Classification } from '../llm/classify.ts'
import { createHandleMessage } from './handle-message.ts'

const askedAt = new Date('2026-12-09T12:00:00Z')
const minutes = (n: number) => new Date(askedAt.getTime() + n * 60 * 1000)

const item = (currency: string | null) => ({
  amount: 5000,
  currency,
  category: 'food' as const,
  description: 'empanada',
  date: null,
  usageStart: null,
  usageEnd: null,
  periodVague: false,
})

const question = (overrides: Partial<PendingRequest> = {}): PendingRequest => ({
  id: 1,
  userId: 1,
  type: 'currency',
  originalMessage: 'empanada 5000 pesos',
  originalSentAt: askedAt,
  telegramBotMessageId: 600,
  expiresAt: minutes(10),
  createdAt: askedAt,
  ...overrides,
})

function setup(pending: PendingRequest | undefined, classify: (text: string) => Classification) {
  const inserted: NewExpense[][] = []
  const deleted: unknown[] = []
  const sendMessage = vi.fn(async (_input: { text: string }) => ({ messageId: 777 }))
  const classifier = vi.fn(async (input: { text: string }) => classify(input.text))
  const handle = createHandleMessage({
    now: () => minutes(15),
    classify: classifier,
    getTimezone: async () => 'America/Sao_Paulo',
    findExpensesByMessage: async () => [],
    sendMessage,
    setBotMessageId: async () => {},
    convert: async (amount: number) => ({ status: 'converted', baseAmount: amount, rate: 1 }),
    insertExpenses: async (rows: NewExpense[]) => {
      inserted.push(rows)
      return rows.map((_, i) => ({ id: i + 1, ...rows[i] }))
    },
    createPendingRequest: async () => {},
    findPendingRequest: async (query: { type: string; at: Date }) =>
      pending && pending.type === query.type && query.at < pending.expiresAt ? pending : undefined,
    findAnyPendingRequest: async () => pending,
    deletePendingRequest: async (query: unknown) => {
      deleted.push(query)
    },
  } as unknown as Parameters<typeof createHandleMessage>[0])
  const send = (text: string, sentAt = minutes(1), replyToMessageId: number | null = 600) =>
    handle({
      user: { id: 1 },
      message: {
        kind: 'new',
        messageId: 42,
        chatId: -1,
        text,
        sentAt,
        replyToMessageId: replyToMessageId ?? undefined,
      },
    } as unknown as Parameters<typeof handle>[0])
  return { send, inserted, deleted, sendMessage, classifier }
}

describe('a currency answer that no alias reads', () => {
  it('re-classifies the original with the answer appended and saves it', async () => {
    const s = setup(question(), (text) => ({
      intent: 'ADD_EXPENSE',
      items: [item(text.includes('(pesos argentinos)') ? 'ARS' : null)],
    }))

    await s.send('pesos argentinos')

    expect(s.classifier.mock.calls[0]?.[0].text).toBe('empanada 5000 pesos (pesos argentinos)')
    expect(s.inserted[0]?.map((row) => row.originalCurrency)).toEqual(['ARS'])
    expect(s.deleted).toEqual([{ telegramBotMessageId: 600, userId: 1 }])
  })

  it('says it did not understand and keeps the question when no currency comes out', async () => {
    const s = setup(question(), () => ({ intent: 'ADD_EXPENSE', items: [item(null)] }))

    await s.send('banana')

    expect(s.inserted).toEqual([])
    expect(s.deleted).toEqual([])
    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(
      'Não entendi a moeda. Responda com o nome ou o código, ex.: pesos argentinos ou ARS.',
    )
  })

  it('says it did not understand when the classifier reads the text as something else', async () => {
    const s = setup(question(), () => ({ intent: 'NONE', items: [] }))

    await s.send('banana')

    expect(s.deleted).toEqual([])
    expect(s.sendMessage.mock.calls[0]?.[0].text).toMatch(/^Não entendi a moeda/)
  })
})

describe('yen and other road currencies', () => {
  it.each([
    ['ienes', 'JPY'],
    ['yen', 'JPY'],
    ['dong', 'VND'],
    ['baht', 'THB'],
  ])('reads %s as %s without the classifier', (word, code) => {
    expect(parseCurrencyReply(word)).toBe(code)
  })

  it('leaves a bare peso ambiguous', () => {
    expect(parseCurrencyReply('pesos')).toBeUndefined()
  })
})

describe('a reply to an expired question', () => {
  it.each([
    ['currency', 'Essa pergunta expirou. Envie o gasto de novo, ex.: táxi 30 reais.'],
    ['dates', 'Essa pergunta expirou. Envie o gasto de novo, ex.: táxi 30 reais.'],
    ['confirm_delete', 'Essa pergunta expirou. Envie o pedido de novo.'],
    ['choose_expense', 'Essa pergunta expirou. Envie o pedido de novo.'],
  ] as const)('tells the author a %s question expired and closes it', async (type, text) => {
    const s = setup(question({ type }), () => ({ intent: 'ADD_EXPENSE', items: [item('BRL')] }))

    await s.send('reais', minutes(11))

    expect(s.sendMessage.mock.calls.map((call) => call[0].text)).toEqual([text])
    expect(s.classifier).not.toHaveBeenCalled()
    expect(s.inserted).toEqual([])
    expect(s.deleted).toEqual([{ telegramBotMessageId: 600, userId: 1 }])
  })

  it('tells the author a late reply of several choice numbers expired', async () => {
    const s = setup(question({ type: 'choose_expense' }), () => ({ intent: 'NONE', items: [] }))

    await s.send('1 e 2', minutes(11))

    expect(s.sendMessage.mock.calls.map((call) => call[0].text)).toEqual([
      'Essa pergunta expirou. Envie o pedido de novo.',
    ])
    expect(s.deleted).toEqual([{ telegramBotMessageId: 600, userId: 1 }])
  })

  it('handles a reply with an amount as an expense of its own', async () => {
    const s = setup(question(), () => ({ intent: 'ADD_EXPENSE', items: [item('BRL')] }))

    await s.send('táxi 30 reais', minutes(11))

    expect(s.inserted).not.toEqual([])
  })

  it('leaves a plain message alone', async () => {
    const s = setup(question(), () => ({ intent: 'NONE', items: [] }))

    await s.send('oi', minutes(11), null)

    expect(s.sendMessage).not.toHaveBeenCalled()
    expect(s.deleted).toEqual([])
  })
})
