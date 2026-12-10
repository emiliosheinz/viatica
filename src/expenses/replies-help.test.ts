import { describe, expect, it } from 'vitest'
import { CATEGORY_LABELS_PT } from './categories.ts'
import { HELP } from './replies.ts'

describe('HELP', () => {
  it('stays short enough for a phone and lists every category', () => {
    expect(HELP.split('\n').length).toBeLessThanOrEqual(12)
    for (const label of Object.values(CATEGORY_LABELS_PT)) expect(HELP).toContain(label)
  })

  it('covers every supported action', () => {
    for (const topic of ['Gastos', 'Orçamento', 'Saldo', 'Resumo', 'Corrigir', 'Apagar', 'Fuso'])
      expect(HELP).toContain(topic)
  })
})
