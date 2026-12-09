import { describe, expect, it } from 'vitest'
import { CATEGORIES, CATEGORY_LABELS_PT, type Category } from './categories.ts'

describe('CATEGORIES', () => {
  it('lists the six categories in display order', () => {
    expect(CATEGORIES).toEqual(['food', 'transport', 'lodging', 'leisure', 'shopping', 'other'])
  })
})

describe('CATEGORY_LABELS_PT', () => {
  it('names every category in Portuguese', () => {
    expect(CATEGORY_LABELS_PT).toStrictEqual({
      food: 'alimentação',
      transport: 'transporte',
      lodging: 'hospedagem',
      leisure: 'lazer',
      shopping: 'compras',
      other: 'outros',
    })
  })

  it('requires a label for every category', () => {
    // @ts-expect-error a label map missing a category must not type-check
    const missingOther: Record<Category, string> = {
      food: 'alimentação',
      transport: 'transporte',
      lodging: 'hospedagem',
      leisure: 'lazer',
      shopping: 'compras',
    }

    expect(Object.keys(missingOther)).not.toContain('other')
  })
})
