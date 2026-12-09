/** The fixed expense categories, in display order. Stored as-is in the database enum. */
export const CATEGORIES = ['food', 'transport', 'lodging', 'leisure', 'shopping', 'other'] as const

export type Category = (typeof CATEGORIES)[number]

/** How each category is named in the bot's Portuguese replies. */
export const CATEGORY_LABELS_PT: Record<Category, string> = {
  food: 'alimentação',
  transport: 'transporte',
  lodging: 'hospedagem',
  leisure: 'lazer',
  shopping: 'compras',
  other: 'outros',
}
