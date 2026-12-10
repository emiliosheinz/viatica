import { describe, expect, it, vi } from 'vitest'
import type { NewExpense } from '../db/expenses.ts'
import type { ExpenseItem } from '../expenses/add-expenses.ts'
import { NEW_EXPENSE_MONTH_CLOSED } from '../expenses/replies.ts'
import type { Classification } from '../llm/classify.ts'
import { createHandleMessage } from './handle-message.ts'

// 2026-12-09T12:00:00Z
const sentAt = new Date('2026-12-09T12:00:00Z')
const message = {
  kind: 'message' as const,
  updateId: 9,
  telegramUserId: 555,
  messageId: 42,
  chatId: -100123,
  text: 'gastei 50 reais de farmácia',
  sentAt,
}
const item = (over: Partial<ExpenseItem>): ExpenseItem => ({
  amount: 50,
  currency: 'BRL',
  category: 'other',
  description: 'farmácia',
  date: null,
  ...over,
})

function setup(items: ExpenseItem[]) {
  const inserted: NewExpense[][] = []
  const sendMessage = vi.fn(async (_input: { text: string }) => ({ messageId: 777 }))
  const handle = createHandleMessage({
    now: () => sentAt,
    classify: async () => ({ intent: 'ADD_EXPENSE', items }) as Classification,
    getTimezone: async () => 'America/Sao_Paulo',
    convert: async (amount: number) => ({
      status: 'converted' as const,
      baseAmount: amount,
      rate: 1,
    }),
    insertExpenses: async (rows: NewExpense[]) => {
      inserted.push(rows)
    },
    findExpensesByMessage: async () => [],
    sendMessage,
    getDailyBalance: async () => null,
    budgetNotes: async () => [],
  } as unknown as Parameters<typeof createHandleMessage>[0])
  return { handle: () => handle({ user: { id: 1 }, message }), inserted, sendMessage }
}

describe('new expense in a closed month', () => {
  it('refuses it and saves nothing, not even the open-month items', async () => {
    const { handle, inserted, sendMessage } = setup([
      item({ date: '2026-11-15' }),
      item({ description: 'cafe' }),
    ])
    await handle()
    expect(inserted).toEqual([])
    expect(sendMessage).toHaveBeenCalledOnce()
    expect(sendMessage.mock.calls[0]?.[0].text).toBe(NEW_EXPENSE_MONTH_CLOSED)
  })

  it('refuses a stay that starts in a closed month', async () => {
    const { handle, inserted } = setup([item({ usageStart: '2026-11-28', usageEnd: '2026-12-03' })])
    await handle()
    expect(inserted).toEqual([])
  })

  it('saves an expense in the current month', async () => {
    const { handle, inserted } = setup([item({ date: '2026-12-02' })])
    await handle()
    expect(inserted).toHaveLength(1)
  })
})
