import { describe, expect, it } from 'vitest'
import {
  FLIGHT_NOT_UNDERSTOOD,
  FLIGHT_QUESTION,
  HELP,
  STAY_NOT_UNDERSTOOD,
  STAY_QUESTION,
} from './replies.ts'

describe('flight replies', () => {
  it('shows how to log a flight with its stay in the help', () => {
    expect(HELP.split('\n')).toContain('Voos: passagem 1200 reais dia 15/01, ficamos 3 meses')
  })

  it('asks for the stay, or for the day and the stay, with an example answer', () => {
    expect(STAY_QUESTION).toBe('Até quando vocês ficam? Ex.: 3 meses ou até 10/04')
    expect(FLIGHT_QUESTION).toBe('Quando é o voo e até quando vocês ficam? Ex.: 15/01, 3 meses')
  })

  it('asks for an estimate when the answer gives no stay', () => {
    expect(STAY_NOT_UNDERSTOOD).toBe(
      'Pode ser uma estimativa, dá para corrigir depois. Ex.: 3 meses ou até 10/04',
    )
    expect(FLIGHT_NOT_UNDERSTOOD).toBe(
      'Pode ser uma estimativa, dá para corrigir depois. Ex.: 15/01, 3 meses',
    )
  })
})
