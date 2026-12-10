import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import type { NewExpense, StoredExpense } from '../db/expenses.ts'
import type { NewPendingRequest, PendingRequest } from '../db/pending-requests.ts'
import {
  EDIT_NOT_APPLIED,
  FLIGHT_NOT_UNDERSTOOD,
  FLIGHT_QUESTION,
  NEW_EXPENSE_MONTH_CLOSED,
  QUESTION_EXPIRED,
  STAY_NOT_UNDERSTOOD,
  STAY_QUESTION,
} from '../expenses/replies.ts'
import type { Classification } from '../llm/classify.ts'
import { createHandleMessage } from './handle-message.ts'

// 2026-12-10 12:00 in São Paulo.
const SENT_AT = Date.parse('2026-12-10T15:00:00Z') / 1000
const BOT_QUESTION_ID = 777

const ana = { id: 1, name: 'Ana' }

/** A flight item as the classifier returns it; fields override. */
function flightItem(fields: Partial<Classification['items'][number]> = {}) {
  return {
    amount: 1200,
    currency: 'BRL',
    category: 'transport',
    description: 'passagem JP',
    date: null,
    flight: true,
    ...fields,
  } as Classification['items'][number]
}

function addition(...items: Classification['items']): Classification {
  return { intent: 'ADD_EXPENSE', items }
}

function updateWith(
  text: string,
  {
    messageId = 10,
    date = SENT_AT,
    replyTo,
  }: { messageId?: number; date?: number; replyTo?: number } = {},
) {
  return {
    update_id: messageId,
    message: {
      message_id: messageId,
      date,
      chat: { id: -100123, type: 'supergroup' },
      from: { id: 555, is_bot: false },
      text,
      ...(replyTo !== undefined && { reply_to_message: { message_id: replyTo } }),
    },
  }
}

/** A stay question asked about `originalMessage` at SENT_AT, open for 10 minutes. */
function stayRequest(
  originalMessage: string,
  outbound: string | null,
  fields: Partial<PendingRequest> = {},
): PendingRequest {
  return {
    id: 1,
    userId: ana.id,
    type: 'stay',
    originalMessage,
    originalSentAt: new Date(SENT_AT * 1000),
    telegramBotMessageId: BOT_QUESTION_ID,
    expiresAt: new Date((SENT_AT + 600) * 1000),
    payload: { outbound },
    createdAt: new Date(SENT_AT * 1000),
    ...fields,
  }
}

function setup({
  classification,
  pending,
  existing = [],
  now = new Date(SENT_AT * 1000),
}: {
  classification: Classification | ((text: string) => Classification)
  pending?: PendingRequest
  existing?: StoredExpense[]
  now?: Date
}) {
  const inserted: NewExpense[][] = []
  const classify = vi.fn(async (input: { text: string; now: Date; timezone: string }) =>
    typeof classification === 'function' ? classification(input.text) : classification,
  )
  const insertExpenses = vi.fn(async (rows: NewExpense[]) => {
    inserted.push(rows)
  })
  const sendMessage = vi.fn(
    async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
      messageId: BOT_QUESTION_ID + 1,
    }),
  )
  const createPendingRequest = vi.fn(async (_row: NewPendingRequest) => {})
  const findPendingRequest = vi.fn(
    async (
      query: Pick<PendingRequest, 'telegramBotMessageId' | 'userId' | 'type'> & { at: Date },
    ) =>
      pending &&
      pending.telegramBotMessageId === query.telegramBotMessageId &&
      pending.userId === query.userId &&
      pending.type === query.type &&
      query.at < pending.expiresAt
        ? pending
        : undefined,
  )
  const findAnyPendingRequest = vi.fn(
    async (query: Pick<PendingRequest, 'telegramBotMessageId' | 'userId'>) =>
      pending &&
      pending.telegramBotMessageId === query.telegramBotMessageId &&
      pending.userId === query.userId
        ? pending
        : undefined,
  )
  const updateExpense = vi.fn(async (id: number, changes: Partial<StoredExpense>) => {
    const row = existing.find((candidate) => candidate.id === id)
    return row && ({ ...row, ...changes } as StoredExpense)
  })
  const deletePendingRequest = vi.fn(
    async (_query: Pick<PendingRequest, 'telegramBotMessageId' | 'userId'>) => {},
  )
  const app = createApp({
    pingDb: async () => {},
    webhookSecret: 's',
    findUser: async () => ana,
    claimUpdate: async () => true,
    releaseUpdate: async () => {},
    handleMessage: createHandleMessage({
      classify,
      getTimezone: async () => 'America/Sao_Paulo',
      setTimezone: async (name) => name,
      setBudget: async (input) => ({
        monthlyAmount: input.amount,
        effectiveFrom: input.effectiveFrom,
      }),
      convert: async (amount) => ({ status: 'converted', baseAmount: amount, rate: 1 }),
      insertExpenses,
      findExpensesByMessage: async (messageId: number) =>
        existing.length > 0
          ? existing.filter((row) => row.telegramUserMessageId === messageId)
          : (inserted[0] ?? []).map(
              (row, i) => ({ ...row, id: i + 1, telegramBotMessageId: null }) as StoredExpense,
            ),
      setBotMessageId: async () => {},
      findExpensesByBotMessage: async (id: number) =>
        existing.filter((row) => row.telegramBotMessageId === id),
      updateExpense,
      sendMessage,
      createPendingRequest,
      findPendingRequest,
      findAnyPendingRequest,
      deletePendingRequest,
      now: () => now,
    }),
  })
  const post = (body: unknown) =>
    app.request('/telegram/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 's' },
      body: JSON.stringify(body),
    })
  const usage = () => inserted.flat().map((row) => [row.usageStart, row.usageEnd])
  const replies = () => sendMessage.mock.calls.map(([call]) => call.text)
  return {
    post,
    inserted,
    usage,
    replies,
    classify,
    sendMessage,
    createPendingRequest,
    deletePendingRequest,
    updateExpense,
  }
}

describe('logging a flight', () => {
  it('spreads a round trip from the outbound day to the return day', async () => {
    const s = setup({
      classification: addition(
        flightItem({ amount: 4000, usageStart: '2027-01-10', usageEnd: '2027-01-30' }),
      ),
    })

    await s.post(updateWith('passagem Lisboa 4000 reais ida 10/01 volta 30/01'))

    expect(s.usage()).toEqual([['2027-01-10', '2027-01-30']])
  })

  it('ends a one-way stay after its stated length', async () => {
    const s = setup({
      classification: addition(
        flightItem({ usageStart: '2027-01-15', duration: { count: 3, unit: 'month' } }),
      ),
    })

    await s.post(updateWith('Passagem JP 1200 reais dia 15/01 vamos ficar uns 3 meses'))

    expect(s.usage()).toEqual([['2027-01-15', '2027-04-15']])
  })

  it('ends a one-way stay on the stated day, even when a length is stated too', async () => {
    const s = setup({
      classification: addition(
        flightItem({
          usageStart: '2027-01-15',
          usageEnd: '2027-04-10',
          duration: { count: 3, unit: 'month' },
        }),
      ),
    })

    await s.post(updateWith('passagem JP 1200 reais dia 15/01, 3 meses, ficamos até 10/04'))

    expect(s.usage()).toEqual([['2027-01-15', '2027-04-10']])
  })

  it('spreads a flight dated earlier this month from that day', async () => {
    const s = setup({
      classification: addition(flightItem({ usageStart: '2026-12-02', usageEnd: '2027-01-10' })),
    })

    await s.post(updateWith('passagem JP 1200 reais dia 02/12, ficamos até 10/01'))

    expect(s.usage()).toEqual([['2026-12-02', '2027-01-10']])
  })

  it('asks for the stay when a stated range was read with other days', async () => {
    const s = setup({
      classification: addition(flightItem({ usageStart: '2027-01-15', usageEnd: '2027-04-11' })),
    })

    await s.post(updateWith('passagem JP 1200 reais de 15/01 até 10/04'))

    expect(s.inserted).toEqual([])
    expect(s.replies()).toEqual([STAY_QUESTION])
  })

  it('asks for the stay when a stated range was read as a day and a length', async () => {
    const s = setup({
      classification: addition(
        flightItem({ usageStart: '2027-01-15', duration: { count: 2, unit: 'month' } }),
      ),
    })

    await s.post(updateWith('passagem JP 1200 reais de 15/01 até 20/03, uns 2 meses'))

    expect(s.inserted).toEqual([])
    expect(s.replies()).toEqual([STAY_QUESTION])
  })

  it('asks for the stay of a flight with only its day, saving nothing', async () => {
    const s = setup({ classification: addition(flightItem({ usageStart: '2027-01-15' })) })

    await s.post(updateWith('passagem JP 1200 reais dia 15/01'))

    expect(s.inserted).toEqual([])
    expect(s.sendMessage).toHaveBeenCalledWith({
      chatId: -100123,
      text: STAY_QUESTION,
      replyToMessageId: 10,
    })
    expect(s.createPendingRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'stay',
        payload: { outbound: '2027-01-15' },
        expiresAt: new Date((SENT_AT + 600) * 1000),
      }),
    )
  })

  it('asks for the day and the stay of a flight with neither', async () => {
    const s = setup({ classification: addition(flightItem()) })

    await s.post(updateWith('passagem JP 1200 reais'))

    expect(s.inserted).toEqual([])
    expect(s.replies()).toEqual([FLIGHT_QUESTION])
    expect(s.createPendingRequest).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'stay', payload: { outbound: null } }),
    )
  })

  it.each([
    ['ends on the outbound day', '2027-01-15'],
    ['ends before the outbound day', '2027-01-10'],
  ])('asks for the stay when it %s', async (_name, usageEnd) => {
    const s = setup({
      classification: addition(flightItem({ usageStart: '2027-01-15', usageEnd })),
    })

    await s.post(updateWith('passagem JP 1200 reais dia 15/01, ficamos até 15/01'))

    expect(s.inserted).toEqual([])
    expect(s.replies()).toEqual([STAY_QUESTION])
  })

  it('asks for the currency first, then the stay', async () => {
    const s = setup({
      classification: addition(flightItem({ currency: null, usageStart: '2027-01-15' })),
    })

    await s.post(updateWith('passagem JP 1200 dia 15/01'))

    expect(s.createPendingRequest).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'currency' }),
    )
  })

  it('holds the other items of the message until the stay is answered', async () => {
    const uber = { ...flightItem({ amount: 50, description: 'uber' }), flight: false }
    const s = setup({ classification: addition(flightItem({ usageStart: '2027-01-15' }), uber) })

    await s.post(updateWith('passagem JP 1200 reais dia 15/01 e uber 50 reais'))

    expect(s.inserted).toEqual([])
    expect(s.replies()).toEqual([STAY_QUESTION])
  })

  it('reads a bare "voo" message with the classifier, which can tell it is a flight', async () => {
    const s = setup({ classification: addition(flightItem({ usageStart: '2027-01-15' })) })

    await s.post(updateWith('voo 1200 reais'))

    expect(s.classify).toHaveBeenCalled()
    expect(s.replies()).toEqual([STAY_QUESTION])
  })

  it('refuses a flight whose outbound day is in a closed month, without asking its stay', async () => {
    const s = setup({ classification: addition(flightItem({ usageStart: '2026-11-15' })) })

    await s.post(updateWith('passagem JP 1200 reais dia 15/11'))

    expect(s.inserted).toEqual([])
    expect(s.replies()).toEqual([NEW_EXPENSE_MONTH_CLOSED])
  })

  it('refuses a flight from a closed month even when its stay reaches open months', async () => {
    const s = setup({
      classification: addition(
        flightItem({ usageStart: '2026-11-15', duration: { count: 3, unit: 'month' } }),
      ),
    })

    await s.post(updateWith('passagem JP 1200 reais dia 15/11, ficamos 3 meses'))

    expect(s.inserted).toEqual([])
    expect(s.replies()).toEqual([NEW_EXPENSE_MONTH_CLOSED])
  })

  it.each([
    ['a bus there and back', 'ônibus Recife 150 reais dia 20/01, volta dia 25/01', '2027-01-20'],
    ['a flight extra', 'bagagem extra 200 reais dia 15/01', '2027-01-15'],
  ])('keeps %s on its one day without asking', async (_name, text, day) => {
    const s = setup({
      classification: addition(flightItem({ flight: false, amount: 150, usageStart: day })),
    })

    await s.post(updateWith(text))

    expect(s.usage()).toEqual([[day, day]])
    expect(s.createPendingRequest).not.toHaveBeenCalled()
  })
})

const ORIGINAL = 'passagem JP 1200 reais dia 15/01'
const original = addition(flightItem({ usageStart: '2027-01-15' }))
const reply = (text: string, after = 60) =>
  updateWith(text, { messageId: 11, date: SENT_AT + after, replyTo: BOT_QUESTION_ID })

describe('answering the stay question', () => {
  it.each([
    ['3 meses', '2027-04-15'],
    ['uns 3 meses', '2027-04-15'],
    ['2 semanas', '2027-01-29'],
    ['40 dias', '2027-02-24'],
    ['até 10/04', '2027-04-10'],
    ['10/04', '2027-04-10'],
  ])('saves the flight with the stay "%s" ending on %s', async (answer, usageEnd) => {
    const s = setup({
      classification: original,
      pending: stayRequest(ORIGINAL, '2027-01-15'),
      now: new Date((SENT_AT + 60) * 1000),
    })

    await s.post(reply(answer))

    expect(s.usage()).toEqual([['2027-01-15', usageEnd]])
    expect(s.inserted[0]?.[0]?.purchasedAt).toEqual(new Date(SENT_AT * 1000))
    expect(s.replies()[0]).toMatch(/^Registrado: /)
    expect(s.deletePendingRequest).toHaveBeenCalledWith({
      telegramBotMessageId: BOT_QUESTION_ID,
      userId: 1,
    })
  })

  it('saves the answered stay even when it differs from a range the message wrote', async () => {
    const s = setup({
      classification: addition(flightItem({ usageStart: '2027-01-15', usageEnd: '2027-04-11' })),
      pending: stayRequest('passagem JP 1200 reais de 15/01 até 10/04', '2027-01-15'),
      now: new Date((SENT_AT + 60) * 1000),
    })

    await s.post(reply('3 meses'))

    expect(s.usage()).toEqual([['2027-01-15', '2027-04-15']])
  })

  it('saves the answered stay when the re-read original invents one', async () => {
    const s = setup({
      classification: addition(
        flightItem({ usageStart: '2027-01-15', duration: { count: 1, unit: 'month' } }),
      ),
      pending: stayRequest(ORIGINAL, '2027-01-15'),
      now: new Date((SENT_AT + 60) * 1000),
    })

    await s.post(reply('3 meses'))

    expect(s.usage()).toEqual([['2027-01-15', '2027-04-15']])
  })

  it('keeps the outbound day the question was asked about', async () => {
    const s = setup({
      classification: addition(flightItem({ usageStart: '2027-01-16' })),
      pending: stayRequest(ORIGINAL, '2027-01-15'),
      now: new Date((SENT_AT + 60) * 1000),
    })

    await s.post(reply('3 meses'))

    expect(s.usage()).toEqual([['2027-01-15', '2027-04-15']])
  })

  it.each(['15/01, 3 meses', '15/01 até 15/04', '15/01 a 15/04'])(
    'saves a flight with no day from the answer "%s"',
    async (answer) => {
      const s = setup({
        classification: addition(flightItem()),
        pending: stayRequest('passagem JP 1200 reais', null),
        now: new Date((SENT_AT + 60) * 1000),
      })

      await s.post(reply(answer))

      expect(s.usage()).toEqual([['2027-01-15', '2027-04-15']])
    },
  )

  it.each(['não sei', 'talvez', 'depois vejo', '0 dias', '15/01', 'até 10/01/2027'])(
    'asks for an estimate when the answer "%s" gives no stay, keeping the question open',
    async (answer) => {
      const s = setup({
        classification: (text) => (text === answer ? { intent: 'NONE', items: [] } : original),
        pending: stayRequest(ORIGINAL, '2027-01-15'),
        now: new Date((SENT_AT + 60) * 1000),
      })

      await s.post(reply(answer))

      expect(s.inserted).toEqual([])
      expect(s.replies()).toEqual([STAY_NOT_UNDERSTOOD])
      expect(s.deletePendingRequest).not.toHaveBeenCalled()
    },
  )

  it.each(['15/01', '3 meses'])(
    'asks for an estimate of both when the answer "%s" to the day-and-stay question gives one',
    async (answer) => {
      const s = setup({
        classification: (text) =>
          text === answer ? { intent: 'NONE', items: [] } : addition(flightItem()),
        pending: stayRequest('passagem JP 1200 reais', null),
        now: new Date((SENT_AT + 60) * 1000),
      })

      await s.post(reply(answer))

      expect(s.inserted).toEqual([])
      expect(s.replies()).toEqual([FLIGHT_NOT_UNDERSTOOD])
    },
  )

  it('tells a late answer that the question expired', async () => {
    const s = setup({
      classification: original,
      pending: stayRequest(ORIGINAL, '2027-01-15'),
      now: new Date((SENT_AT + 700) * 1000),
    })

    await s.post(reply('3 meses', 700))

    expect(s.inserted).toEqual([])
    expect(s.replies()).toEqual([QUESTION_EXPIRED])
  })

  it("handles another person's answer as their own message, leaving the question open", async () => {
    const s = setup({
      classification: { intent: 'NONE', items: [] },
      pending: stayRequest(ORIGINAL, '2027-01-15', { userId: 2 }),
      now: new Date((SENT_AT + 60) * 1000),
    })

    await s.post(reply('3 meses'))

    expect(s.inserted).toEqual([])
    expect(s.classify).toHaveBeenCalledWith(expect.objectContaining({ text: '3 meses' }))
    expect(s.deletePendingRequest).not.toHaveBeenCalled()
  })

  it('only repeats the confirmation of a redelivered answer', async () => {
    const stored = {
      id: 1,
      userId: 1,
      originalAmount: '1200.00',
      originalCurrency: 'BRL',
      baseAmount: '1200.00',
      exchangeRate: '1',
      conversionStatus: 'converted',
      category: 'transport',
      description: 'passagem JP',
      purchasedAt: new Date(SENT_AT * 1000),
      usageStart: '2027-01-15',
      usageEnd: '2027-04-15',
      telegramUserMessageId: 11,
      itemIndex: 0,
      // The first delivery saved the flight but crashed before confirming it.
      telegramBotMessageId: null,
    } as unknown as StoredExpense
    const s = setup({
      classification: original,
      pending: stayRequest(ORIGINAL, '2027-01-15'),
      existing: [stored],
      now: new Date((SENT_AT + 60) * 1000),
    })

    await s.post(reply('3 meses'))

    expect(s.inserted).toEqual([])
    expect(s.replies()[0]).toMatch(/^Registrado: /)
    expect(s.deletePendingRequest).toHaveBeenCalled()
  })

  it('asks for the stay after the currency is answered, then saves with both', async () => {
    const currencyRequest = {
      ...stayRequest('passagem JP 1200 dia 15/01', null),
      type: 'currency' as const,
      payload: null,
    }
    const s = setup({
      classification: addition(flightItem({ currency: null, usageStart: '2027-01-15' })),
      pending: currencyRequest,
      now: new Date((SENT_AT + 60) * 1000),
    })

    await s.post(reply('reais'))

    expect(s.inserted).toEqual([])
    expect(s.replies()).toEqual([STAY_QUESTION])
    expect(s.createPendingRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'stay',
        originalMessage: 'passagem JP 1200 dia 15/01 (BRL)',
        payload: { outbound: '2027-01-15' },
      }),
    )

    const answered = setup({
      classification: addition(flightItem({ currency: null, usageStart: '2027-01-15' })),
      pending: stayRequest('passagem JP 1200 dia 15/01 (BRL)', '2027-01-15'),
      now: new Date((SENT_AT + 120) * 1000),
    })
    await answered.post(reply('3 meses', 120))

    expect(answered.inserted[0]?.[0]).toMatchObject({
      originalCurrency: 'BRL',
      usageStart: '2027-01-15',
      usageEnd: '2027-04-15',
    })
  })

  it('saves every item of the message once the stay is answered', async () => {
    const uber = { ...flightItem({ amount: 50, description: 'uber' }), flight: false }
    const s = setup({
      classification: addition(flightItem({ usageStart: '2027-01-15' }), uber),
      pending: stayRequest('passagem JP 1200 reais dia 15/01 e uber 50 reais', '2027-01-15'),
      now: new Date((SENT_AT + 60) * 1000),
    })

    await s.post(reply('3 meses'))

    expect(s.usage()).toEqual([
      ['2027-01-15', '2027-04-15'],
      ['2026-12-10', '2026-12-10'],
    ])
  })
})

describe('editing an answered stay', () => {
  it('does not offer to delete the flight an edited stay answer saved', async () => {
    const saved = {
      id: 1,
      userId: 1,
      originalAmount: '1200.00',
      originalCurrency: 'BRL',
      category: 'transport',
      description: 'passagem JP',
      purchasedAt: new Date(SENT_AT * 1000),
      usageStart: '2027-01-15',
      usageEnd: '2027-04-15',
      telegramUserMessageId: 11,
      itemIndex: 0,
      telegramBotMessageId: 900,
      deletedAt: null,
    } as unknown as StoredExpense
    const s = setup({ classification: { intent: 'NONE', items: [] }, existing: [saved] })
    const edited = reply('2 meses')

    await s.post({ update_id: 12, edited_message: { ...edited.message, edit_date: SENT_AT + 90 } })

    expect(s.replies()).toEqual([EDIT_NOT_APPLIED])
  })
})

describe('correcting the stay by replying to the confirmation', () => {
  const confirmed = {
    id: 1,
    userId: 1,
    originalAmount: '1200.00',
    originalCurrency: 'BRL',
    baseAmount: '1200.00',
    exchangeRate: '1',
    conversionStatus: 'converted',
    category: 'transport',
    description: 'passagem JP',
    purchasedAt: new Date(SENT_AT * 1000),
    usageStart: '2027-01-15',
    usageEnd: '2027-04-15',
    telegramUserMessageId: 10,
    itemIndex: 0,
    telegramBotMessageId: 900,
    deletedAt: null,
    updatedAt: new Date(SENT_AT * 1000),
  } as unknown as StoredExpense
  const correction = (text: string) =>
    updateWith(text, { messageId: 12, date: SENT_AT + 120, replyTo: 900 })

  it.each([
    ['na verdade ficamos até 22/02', { usageEnd: '2027-02-22' }, ['2027-01-15', '2027-02-22']],
    [
      'ficamos 2 meses',
      { duration: { count: 2, unit: 'month' } as const },
      ['2027-01-15', '2027-03-15'],
    ],
    ['o voo é dia 20/01', { usageStart: '2027-01-20' }, ['2027-01-20', '2027-04-15']],
    ['ficamos até 15/01', { usageEnd: '2027-01-15' }, ['2027-01-15', '2027-04-15']],
  ])(
    'applies "%s" to the stay, keeping the amount',
    async (text, changes, [usageStart, usageEnd]) => {
      const s = setup({
        classification: { intent: 'EDIT_EXPENSE', items: [], changes },
        existing: [confirmed],
        now: new Date((SENT_AT + 120) * 1000),
      })

      await s.post(correction(text))

      expect(s.updateExpense).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ usageStart, usageEnd, originalAmount: '1200.00' }),
      )
      expect(s.replies()[0]).toMatch(/^Atualizado: /)
    },
  )

  it('gives a flight logged on its outbound day alone the stay a reply states', async () => {
    const s = setup({
      classification: {
        intent: 'EDIT_EXPENSE',
        items: [],
        changes: { duration: { count: 3, unit: 'month' } },
      },
      existing: [{ ...confirmed, usageEnd: '2027-01-15' }],
      now: new Date((SENT_AT + 120) * 1000),
    })

    await s.post(correction('ficamos 3 meses'))

    expect(s.updateExpense).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ usageStart: '2027-01-15', usageEnd: '2027-04-15' }),
    )
  })

  it('updates the stay when the original flight message is edited', async () => {
    const s = setup({
      classification: addition(
        flightItem({ usageStart: '2027-01-15', duration: { count: 2, unit: 'month' } }),
      ),
      existing: [confirmed],
      now: new Date((SENT_AT + 120) * 1000),
    })
    const edited = updateWith('Passagem JP 1200 reais dia 15/01 vamos ficar uns 2 meses')

    await s.post({ update_id: 13, edited_message: { ...edited.message, edit_date: SENT_AT + 120 } })

    expect(s.updateExpense).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ usageStart: '2027-01-15', usageEnd: '2027-03-15' }),
    )
    expect(s.replies()[0]).toMatch(/^Atualizado: /)
  })
})
