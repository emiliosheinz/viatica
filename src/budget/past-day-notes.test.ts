import { describe, expect, it } from 'vitest'
import { pastDayNotes } from './alerts.ts'

const deps = { getTimezone: async () => 'America/Sao_Paulo' }
const now = new Date('2026-12-10T15:00:00Z')
const row = (usageStart: string) => ({ usageStart })

describe('pastDayNotes', () => {
  it('names the day of a past expense in the current year', async () => {
    expect(await pastDayNotes(deps, [row('2026-12-09')], now)).toEqual(['Lançado para 09/12'])
  })

  it('adds the year when it is not the current one', async () => {
    expect(await pastDayNotes(deps, [row('2025-11-20')], now)).toEqual(['Lançado para 20/11/2025'])
  })

  it('says nothing for today or future days, and once per distinct day', async () => {
    const rows = [row('2026-12-10'), row('2027-01-05'), row('2026-12-09'), row('2026-12-09')]
    expect(await pastDayNotes(deps, rows, now)).toEqual(['Lançado para 09/12'])
  })

  it('compares against the group timezone day', async () => {
    const lateUtc = new Date('2026-12-10T01:00:00Z')
    expect(await pastDayNotes(deps, [row('2026-12-09')], lateUtc)).toEqual([])
  })
})
