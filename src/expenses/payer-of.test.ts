import { describe, expect, it } from 'vitest'
import { SENDER_PAID } from '../llm/classify.ts'
import { payerOf } from './edit.ts'

const users = [
  { id: 1, name: 'Emilio' },
  { id: 2, name: 'Eduarda Souza' },
]

describe('payerOf', () => {
  it('is the sender when the edit says the sender paid', () => {
    expect(payerOf(users, SENDER_PAID, 2)).toBe(2)
  })

  it('is the one user the name matches', () => {
    expect(payerOf(users, 'eduarda', 1)).toBe(2)
  })

  it('keeps the stored payer when no payer or no user is named', () => {
    expect(payerOf(users, null, 1)).toBeUndefined()
    expect(payerOf(users, 'Carla', 1)).toBeUndefined()
  })
})
