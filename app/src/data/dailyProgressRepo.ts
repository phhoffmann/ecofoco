import { STEP_GOAL_POINTS, type BiomeId } from '../domain/biome'
import type { DailyProgress } from '../domain/types'
import { insertCollectedEntry, newCollectedEntry } from './collectionRepo'
import { getDb } from './db'
import { localDateKey } from './localDate'

export async function getTodayProgress(): Promise<DailyProgress> {
  const db = await getDb()
  const date = localDateKey()
  const res = await db.query('SELECT * FROM daily_progress WHERE date = ?', [date])
  const row = res.values?.[0]
  if (!row) return { date, steps: 0, goalMet: false, drawCompleted: false }
  return { date: row.date, steps: row.steps, goalMet: !!row.goalMet, drawCompleted: !!row.drawCompleted }
}

/** The most recent day with recorded steps, up to and including `today`; null before the first one. */
export async function getLastRecordedDay(today: string): Promise<string | null> {
  const db = await getDb()
  const res = await db.query('SELECT MAX(date) AS date FROM daily_progress WHERE date <= ?', [today])
  return res.values?.[0]?.date ?? null
}

/**
 * Records the steps of one or more days, all in one transaction: today's row marks the days before it
 * as final, so it must never be saved without them.
 *
 * Once a day's StepGoal is met it stays met: raising the goal later that day must not take back the
 * Draw or the Points the day already earned, which it keeps at the rate they were earned at. A reading
 * that changes nothing leaves the row as it was, so it is not queued for sync again.
 */
export async function recordSteps(days: readonly { date: string; steps: number }[], stepGoal: number): Promise<void> {
  const db = await getDb()
  const now = new Date().toISOString()
  await db.executeSet(
    days.map(({ date, steps }) => {
      const goalMet = steps >= stepGoal
      return {
        statement: `INSERT INTO daily_progress (date, steps, goalMet, drawCompleted, points, updatedAt, pendingSync)
          VALUES (?, ?, ?, 0, ?, ?, 1)
          ON CONFLICT(date) DO UPDATE SET
            steps = excluded.steps,
            goalMet = MAX(goalMet, excluded.goalMet),
            points = CASE WHEN goalMet = 0 THEN excluded.points ELSE points END,
            updatedAt = excluded.updatedAt,
            pendingSync = 1
          WHERE daily_progress.steps <> excluded.steps OR daily_progress.goalMet < excluded.goalMet`,
        values: [date, steps, goalMet ? 1 : 0, goalMet ? STEP_GOAL_POINTS : 0, now],
      }
    }),
    true,
  )
}

/**
 * Spends today's Draw on an Animal, in one transaction. Returns false, collecting nothing, unless today's
 * StepGoal is met and its Draw unused: the database decides, since the screen may still show yesterday or
 * a Draw that a first tap is already spending.
 */
export async function recordDraw(speciesId: string, biomeId: BiomeId): Promise<boolean> {
  const db = await getDb()
  const entry = newCollectedEntry(speciesId, 'draw')
  const today = localDateKey(new Date(entry.collectedAt))
  const drawAvailable = 'date = ? AND goalMet = 1 AND drawCompleted = 0'
  await db.executeSet(
    [
      insertCollectedEntry(entry, { biomeId }, {
        condition: `EXISTS (SELECT 1 FROM daily_progress WHERE ${drawAvailable})`,
        values: [today],
      }),
      {
        statement: `UPDATE daily_progress SET drawCompleted = 1, updatedAt = ?, pendingSync = 1 WHERE ${drawAvailable}`,
        values: [entry.collectedAt, today],
      },
    ],
    true,
  )
  const res = await db.query('SELECT id FROM collected_entries WHERE id = ?', [entry.id])
  return (res.values ?? []).length > 0
}

/** Points earned by meeting the StepGoal, each day at the rate it was earned at. */
export async function sumStepGoalPoints(): Promise<number> {
  const db = await getDb()
  const res = await db.query('SELECT COALESCE(SUM(points), 0) AS points FROM daily_progress')
  return Number(res.values?.[0]?.points ?? 0)
}
