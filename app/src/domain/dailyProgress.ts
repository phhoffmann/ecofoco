import type { DailyProgress } from './types'

/** How far back missed days are caught up, so a long absence can't turn into a long queue of reads. */
export const MAX_CATCH_UP_DAYS = 30

export function canDraw(progress: DailyProgress): boolean {
  return progress.goalMet && !progress.drawCompleted
}

function dayBefore(day: string): string {
  // Calendar arithmetic on the date alone: UTC has no daylight saving to skip or repeat a day.
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}

/**
 * The local days whose steps are still to record, oldest first and always ending with today.
 *
 * The last recorded day is included when it is over, since it was read before it ended. Once today is
 * recorded the days before it are final, so lowering the StepGoal can't award them again. With no day
 * recorded yet only today counts: days from before the user connected their steps earn nothing.
 */
export function daysToRecord(lastRecorded: string | null, today: string): string[] {
  const days = [today]
  while (lastRecorded !== null && days[0] > lastRecorded && days.length <= MAX_CATCH_UP_DAYS) {
    days.unshift(dayBefore(days[0]))
  }
  return days
}
