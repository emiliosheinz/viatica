import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import type { MonthBalance } from '../budget/daily-limit.ts'
import type { MonthSummary } from '../expenses/summary.ts'
import type { Classification } from '../llm/classify.ts'
import { createHandleMessage } from './handle-message.ts'

// Dec 10 2026, 12:00 in São Paulo.
const SENT_AT = 1_796_914_800

const january: MonthBalance = { month: '2027-01', budget: 1_500_000, allocated: 300_000 }

function setup(
  classification: Classification,
  { withMonthBalance = true, summary }: { withMonthBalance?: boolean; summary?: MonthSummary } = {},
) {
  const sendMessage = vi.fn(
    async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
      messageId: 777,
    }),
  )
  const getBalance = vi.fn(async () => ({
    day: { dailyLimit: 50_000, spentToday: 0, leftToday: 50_000 },
    monthLeft: 1_100_000,
    month: '2026-12',
    budget: 1_500_000,
    allocated: 400_000,
    nextDayLimit: null,
  }))
  const getMonthBalance = vi.fn(async (_month: string) => january)
  const getMonthSummary = vi.fn(
    async (_now: Date, month?: string): Promise<MonthSummary> =>
      summary ?? {
        month: month ?? '2026-12',
        total: 0,
        byUser: [],
        byCategory: [],
        pendingCount: 0,
      },
  )
  const app = createApp({
    pingDb: async () => {},
    webhookSecret: 's',
    findUser: async () => ({ id: 1, name: 'Ana' }),
    claimUpdate: async () => true,
    releaseUpdate: async () => {},
    handleMessage: createHandleMessage({
      now: () => new Date(SENT_AT * 1000),
      classify: async () => classification,
      getTimezone: async () => 'America/Sao_Paulo',
      convert: vi.fn(),
      insertExpenses: vi.fn(),
      findExpensesByMessage: async () => [],
      setBotMessageId: vi.fn(),
      sendMessage,
      setTimezone: vi.fn(),
      setBudget: vi.fn(),
      createPendingRequest: vi.fn(),
      findPendingRequest: async () => undefined,
      deletePendingRequest: vi.fn(),
      getBalance,
      getMonthSummary,
      ...(withMonthBalance && { getMonthBalance }),
    }),
  })
  const ask = async () => {
    await app.request('/telegram/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 's' },
      body: JSON.stringify({
        update_id: 9,
        message: {
          message_id: 42,
          date: SENT_AT,
          chat: { id: -100123, type: 'supergroup' },
          from: { id: 555, is_bot: false },
          text: 'pergunta',
        },
      }),
    })
    return sendMessage.mock.calls[0]?.[0].text
  }
  return { ask, getBalance, getMonthBalance, getMonthSummary }
}

const balance = (period: Classification['period']): Classification => ({
  intent: 'GET_BALANCE',
  items: [],
  period,
})

const TODAY_REPLY = [
  'Restam hoje: R$ 500,00',
  'Restam no mês: R$ 11.000,00',
  'Orçamento de dezembro de 2026: R$ 15.000,00 · já comprometido: R$ 4.000,00',
].join('\n')

describe('balance for a named period', () => {
  it('answers another month with its budget, what is committed and what is left', async () => {
    const s = setup(balance({ month: '2027-01' }))

    expect(await s.ask()).toBe(
      [
        'Orçamento de janeiro de 2027: R$ 15.000,00',
        'Já comprometido: R$ 3.000,00',
        'Restam no mês: R$ 12.000,00',
      ].join('\n'),
    )
    expect(s.getMonthBalance).toHaveBeenCalledWith('2027-01')
    expect(s.getBalance).not.toHaveBeenCalled()
  })

  it('answers the current month named explicitly with the normal balance', async () => {
    const s = setup(balance({ month: '2026-12' }))

    expect(await s.ask()).toBe(TODAY_REPLY)
    expect(s.getMonthBalance).not.toHaveBeenCalled()
  })

  it('says the daily balance is only for today when asked about another day', async () => {
    const s = setup(balance({ day: '2026-12-24' }))

    expect(await s.ask()).toBe(`O saldo diário é só para hoje.\n${TODAY_REPLY}`)
  })

  it('adds no warning when the named day is today', async () => {
    const s = setup(balance({ day: '2026-12-10' }))

    expect(await s.ask()).toBe(TODAY_REPLY)
  })

  it("answers a day in another month with that month's balance after the warning", async () => {
    const s = setup(balance({ day: '2027-01-05' }))

    expect(await s.ask()).toMatch(/^O saldo diário é só para hoje\.\nOrçamento de janeiro de 2027/)
    expect(s.getMonthBalance).toHaveBeenCalledWith('2027-01')
  })

  it('says only the current balance is available when month balances are not wired', async () => {
    const s = setup(balance({ month: '2027-01' }), { withMonthBalance: false })

    expect(await s.ask()).toBe(`Só tenho o saldo de hoje e deste mês.\n${TODAY_REPLY}`)
  })
})

describe('summary for a named month', () => {
  const summaryOf = (month: string): Classification => ({
    intent: 'GET_SUMMARY',
    items: [],
    period: { month },
  })

  it("asks for that month's summary and names it when empty", async () => {
    const s = setup(summaryOf('2027-01'))

    expect(await s.ask()).toBe('Nenhum gasto em janeiro de 2027.')
    expect(s.getMonthSummary).toHaveBeenCalledWith(new Date(SENT_AT * 1000), '2027-01', undefined)
  })

  it('treats the current month named explicitly as this month', async () => {
    const s = setup(summaryOf('2026-12'))

    expect(await s.ask()).toBe('Nenhum gasto neste mês.')
    expect(s.getMonthSummary).toHaveBeenCalledWith(new Date(SENT_AT * 1000))
  })
})

describe('summary asked for a day', () => {
  const summaryOfDay = (day: string): Classification => ({
    intent: 'GET_SUMMARY',
    items: [],
    period: { day },
  })

  it('says summaries are monthly, then gives the current month for today', async () => {
    const s = setup(summaryOfDay('2026-12-10'))

    expect(await s.ask()).toBe(
      'Resumos são por mês; segue o de dezembro de 2026.\nNenhum gasto neste mês.',
    )
    expect(s.getMonthSummary).toHaveBeenCalledWith(new Date(SENT_AT * 1000))
  })

  it("gives the day's month for another day", async () => {
    const s = setup(summaryOfDay('2027-01-05'))

    expect(await s.ask()).toBe(
      'Resumos são por mês; segue o de janeiro de 2027.\nNenhum gasto em janeiro de 2027.',
    )
    expect(s.getMonthSummary).toHaveBeenCalledWith(new Date(SENT_AT * 1000), '2027-01', undefined)
  })
})
