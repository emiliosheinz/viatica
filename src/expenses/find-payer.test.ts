import { describe, expect, it } from 'vitest'
import { findPayer } from './add-expenses.ts'

const users = [
  { id: 1, name: 'Emílio Heinzmann' },
  { id: 2, name: 'Eduarda' },
]

describe('findPayer', () => {
  it('matches the stored name or its first word, ignoring case and accents', () => {
    expect(findPayer(users, 'EDUARDA')?.id).toBe(2)
    expect(findPayer(users, 'emilio')?.id).toBe(1)
    expect(findPayer(users, 'Emílio Heinzmann')?.id).toBe(1)
  })

  it('matches no one for an unknown name or one several users share', () => {
    expect(findPayer(users, 'Duda')).toBeUndefined()
    expect(findPayer(users, 'Heinzmann')).toBeUndefined()
    expect(findPayer([...users, { id: 3, name: 'Eduarda Lima' }], 'Eduarda')).toBeUndefined()
  })
})
