import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import type { Balance } from '../budget/daily-limit.ts'
import { createHandleMessage } from './handle-message.ts'

function setup(balance: Balance | null) {
  const sendMessage = vi.fn(
    async (_input: { chatId: number; text: string; replyToMessageId?: number }) => ({
      messageId: 777,
    }),
  )
  const app = createApp({
    pingDb: async () => {},
    webhookSecret: 's',
    findUser: async () => ({ id: 1, name: 'Ana' }),
    claimUpdate: async () => true,
    releaseUpdate: async () => {},
    handleMessage: createHandleMessage({
      classify: async () => ({ intent: 'GET_BALANCE', items: [] }),
      getTimezone: async () => 'America/Sao_Paulo',
      setTimezone: async (name) => name,
      setBudget: async () => {
        throw new Error('not expected')
      },
      convert: async () => {
        throw new Error('not expected')
      },
      insertExpenses: async () => {},
      findExpensesByMessage: async () => [],
      setBotMessageId: async () => {},
      sendMessage,
      createPendingRequest: async () => {},
      findPendingRequest: async () => undefined,
      deletePendingRequest: async () => {},
      getBalance: async () => balance,
    }),
  })
  const ask = (text: string) =>
    app.request('/telegram/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 's' },
      body: JSON.stringify({
        update_id: 9,
        message: {
          message_id: 42,
          date: 1_765_000_000,
          chat: { id: -100123, type: 'supergroup' },
          from: { id: 555, is_bot: false },
          text,
        },
      }),
    })
  return { ask, sendMessage }
}

const budget = (total: number, allocated: number) => ({
  month: '2026-12',
  budget: total,
  allocated,
  nextDayLimit: null,
})
const BUDGET_LINE = 'Orçamento de dezembro de 2026: R$ 15.000,00 · já comprometido: R$ 4.200,00'

describe('asking how much is left', () => {
  it('replies with today and the month', async () => {
    const s = setup({
      day: { dailyLimit: 68_750, spentToday: 20_000, leftToday: 48_750 },
      monthLeft: 1_080_000,
      ...budget(1_500_000, 420_000),
    })

    await s.ask('quanto sobra hoje?')

    expect(s.sendMessage).toHaveBeenCalledTimes(1)
    expect(s.sendMessage).toHaveBeenCalledWith({
      chatId: -100123,
      text: `Restam hoje: R$ 487,50\nRestam no mês: R$ 10.800,00\n${BUDGET_LINE}`,
      replyToMessageId: 42,
    })
  })

  it('says no budget is defined when there is none', async () => {
    const s = setup(null)

    await s.ask('quanto sobra hoje?')

    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe('Nenhum orçamento definido')
  })

  it('shows the exceeded line on an overspent day', async () => {
    const s = setup({
      day: { dailyLimit: 68_750, spentToday: 80_000, leftToday: -11_250 },
      monthLeft: 1_020_000,
      ...budget(1_500_000, 480_000),
    })

    await s.ask('quanto sobra hoje?')

    expect(s.sendMessage.mock.calls[0]?.[0].text).toBe(
      'Limite de hoje excedido em R$ 112,50; os próximos dias foram reduzidos.\nRestam no mês: R$ 10.200,00\nOrçamento de dezembro de 2026: R$ 15.000,00 · já comprometido: R$ 4.800,00',
    )
  })
})
