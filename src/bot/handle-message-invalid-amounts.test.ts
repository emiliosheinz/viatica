import { describe, expect, it, vi } from 'vitest'
import { BUDGET_NOT_POSITIVE } from '../budget/budgets.ts'
import type { NewExpense } from '../db/expenses.ts'
import type { ExpenseItem } from '../expenses/add-expenses.ts'
import { AMOUNT_NEGATIVE, AMOUNT_NOT_POSITIVE, NOT_UNDERSTOOD } from '../expenses/replies.ts'
import type { Classification } from '../llm/classify.ts'
import { createHandleMessage } from './handle-message.ts'

const sentAt = new Date('2026-12-09T12:00:00Z')
const message = {
  kind: 'message' as const,
  updateId: 9,
  telegramUserId: 555,
  messageId: 42,
  chatId: -100123,
  text: 'algo que o modelo interpreta',
  sentAt,
}
const item = (over: Partial<ExpenseItem>): ExpenseItem => ({
  amount: 50,
  currency: 'BRL',
  category: 'food',
  description: 'almoço',
  date: null,
  ...over,
})

function setup(classify: () => Promise<Classification>) {
  const inserted: NewExpense[][] = []
  const setBudget = vi.fn()
  const sendMessage = vi.fn(async (_input: { text: string }) => ({ messageId: 777 }))
  const handle = createHandleMessage({
    now: () => sentAt,
    classify,
    getTimezone: async () => 'America/Sao_Paulo',
    convert: async (amount: number) => ({
      status: 'converted' as const,
      baseAmount: amount,
      rate: 1,
    }),
    insertExpenses: async (rows: NewExpense[]) => {
      inserted.push(rows)
    },
    setBudget,
    findExpensesByMessage: async () => [],
    sendMessage,
    balanceLines: async () => [],
    budgetNotes: async () => [],
  } as unknown as Parameters<typeof createHandleMessage>[0])
  return { handle: () => handle({ user: { id: 1 }, message }), inserted, sendMessage, setBudget }
}

const add =
  (...items: ExpenseItem[]) =>
  async () =>
    ({ intent: 'ADD_EXPENSE', items }) as Classification

describe('new message the classifier fails on', () => {
  it('asks the user to rephrase', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { handle, sendMessage } = setup(async () => {
      throw new Error('boom')
    })
    await handle()
    expect(sendMessage.mock.calls[0]?.[0].text).toBe(NOT_UNDERSTOOD)
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })
})

describe('zero budget', () => {
  it('is refused and not saved', async () => {
    const { handle, sendMessage, setBudget } = setup(
      async () =>
        ({
          intent: 'SET_BUDGET',
          items: [],
          budget: { amount: 0, currency: null, month: 3, year: null },
        }) as Classification,
    )
    await handle()
    expect(setBudget).not.toHaveBeenCalled()
    expect(sendMessage.mock.calls[0]?.[0].text).toBe(BUDGET_NOT_POSITIVE)
  })
})

describe('expense with a non-positive amount', () => {
  it('answers a zero amount', async () => {
    const { handle, inserted, sendMessage } = setup(add(item({ amount: 0 })))
    await handle()
    expect(inserted).toEqual([])
    expect(sendMessage.mock.calls[0]?.[0].text).toBe(AMOUNT_NOT_POSITIVE)
  })

  it('answers a negative amount with the refund hint', async () => {
    const { handle, inserted, sendMessage } = setup(add(item({ amount: -40 })))
    await handle()
    expect(inserted).toEqual([])
    expect(sendMessage.mock.calls[0]?.[0].text).toBe(AMOUNT_NEGATIVE)
  })

  it('saves nothing when a zero item sits beside valid ones', async () => {
    const { handle, inserted, sendMessage } = setup(add(item({}), item({ amount: 0 })))
    await handle()
    expect(inserted).toEqual([])
    expect(sendMessage.mock.calls[0]?.[0].text).toBe(AMOUNT_NOT_POSITIVE)
  })
})
