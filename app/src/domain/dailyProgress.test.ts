import { describe, expect, it } from 'vitest'
import { MAX_CATCH_UP_DAYS, canDraw, daysToRecord } from './dailyProgress'
import type { DailyProgress } from './types'

const base: DailyProgress = { date: '2026-09-10', steps: 0, goalMet: false, drawCompleted: false }

describe('canDraw', () => {
  it('is false when the goal has not been met', () => {
    expect(canDraw({ ...base, goalMet: false, drawCompleted: false })).toBe(false)
  })

  it('is false when the draw was already completed today, even if the goal is met', () => {
    expect(canDraw({ ...base, goalMet: true, drawCompleted: true })).toBe(false)
  })

  it('is true when the goal is met and the draw has not happened yet', () => {
    expect(canDraw({ ...base, goalMet: true, drawCompleted: false })).toBe(true)
  })
})

describe('daysToRecord', () => {
  it('is only today before any day was recorded', () => {
    expect(daysToRecord(null, '2026-09-10')).toEqual(['2026-09-10'])
  })

  it('is only today once today was recorded', () => {
    expect(daysToRecord('2026-09-10', '2026-09-10')).toEqual(['2026-09-10'])
  })

  it('goes back to the last recorded day, which was read before it ended', () => {
    expect(daysToRecord('2026-02-27', '2026-03-02')).toEqual(['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-02'])
  })

  it('stops at the catch-up limit after a long absence', () => {
    const days = daysToRecord('2025-01-01', '2026-09-10')

    expect(days).toHaveLength(MAX_CATCH_UP_DAYS + 1)
    expect(days[0]).toBe('2026-08-11')
    expect(days.at(-1)).toBe('2026-09-10')
  })
})
