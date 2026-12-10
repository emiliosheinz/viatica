import { describe, expect, it } from 'vitest'
import { parseYesNo } from './parse-simple.ts'

describe('parseYesNo', () => {
  it('reads sim and yes as yes, não and no as no', () => {
    for (const text of ['sim', 'Sim', ' SIM! ', 'yes']) expect(parseYesNo(text)).toBe(true)
    for (const text of ['não', 'nao', 'Não.', 'no']) expect(parseYesNo(text)).toBe(false)
  })

  it('reads anything else as no answer', () => {
    for (const text of ['talvez', 'sim, apaga', 'claro', ''])
      expect(parseYesNo(text)).toBeUndefined()
  })
})
