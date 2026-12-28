import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

let testDb: TestDb
vi.mock('./db', () => ({ getDb: () => Promise.resolve(testDb) }))

import { getLastRecordedDay, getTodayProgress, recordDraw, recordSteps, sumStepGoalPoints } from './dailyProgressRepo'
import { createTestDb, type TestDb } from './testing/sqliteTestDb'

const TODAY = '2026-09-10'
const recordToday = async (steps: number, stepGoal: number) => {
  await recordSteps([{ date: TODAY, steps }], stepGoal)
  return getTodayProgress()
}
const animals = async () => (await testDb.query('SELECT speciesId, method, biomeId, localDate FROM collected_entries')).values

describe('dailyProgressRepo', () => {
  beforeEach(async () => {
    testDb = await createTestDb()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 8, 10, 12))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns a zeroed record for today when no row exists', async () => {
    expect(await getTodayProgress()).toEqual({ date: TODAY, steps: 0, goalMet: false, drawCompleted: false })
  })

  it.each([
    { steps: 5999, stepGoal: 6000, goalMet: false, points: 0 },
    { steps: 6000, stepGoal: 6000, goalMet: true, points: 20 },
    { steps: 6000, stepGoal: 8000, goalMet: false, points: 0 },
  ])('$steps steps with a goal of $stepGoal earn $points points', async ({ steps, stepGoal, goalMet, points }) => {
    expect(await recordToday(steps, stepGoal)).toEqual({ date: TODAY, steps, goalMet, drawCompleted: false })
    expect(await sumStepGoalPoints()).toBe(points)
  })

  it('keeps the goal met when the step goal is raised later the same day', async () => {
    await recordToday(6500, 6000)

    expect(await recordToday(6600, 8000)).toMatchObject({ steps: 6600, goalMet: true })
    expect(await sumStepGoalPoints()).toBe(20)
  })

  it('keeps the points a day earned before the step goal rate changed', async () => {
    await testDb.run('INSERT INTO daily_progress (date, steps, goalMet, points) VALUES (?, ?, 1, 10)', [TODAY, 6500])

    await recordToday(7000, 6000)

    expect(await sumStepGoalPoints()).toBe(10)
  })

  it('still marks the goal met later in the day once steps reach it', async () => {
    expect((await recordToday(3000, 6000)).goalMet).toBe(false)
    expect((await recordToday(6100, 6000)).goalMet).toBe(true)
  })

  it('saves none of the days when one of them fails', async () => {
    const broken = { date: null as unknown as string, steps: null as unknown as number }

    await expect(recordSteps([{ date: '2026-09-09', steps: 7000 }, broken], 6000)).rejects.toThrow()

    expect(await getLastRecordedDay(TODAY)).toBeNull()
  })

  it('finds the last recorded day, ignoring any the clock has not reached', async () => {
    expect(await getLastRecordedDay(TODAY)).toBeNull()

    await recordSteps(['2026-09-07', '2026-09-08', '2026-09-20'].map((date) => ({ date, steps: 10 })), 6000)

    expect(await getLastRecordedDay(TODAY)).toBe('2026-09-08')
  })

  describe('queueing for sync', () => {
    const now = () => new Date().toISOString()
    const syncFields = async () => (await testDb.query('SELECT updatedAt, pendingSync FROM daily_progress')).values
    /** As if a sync had uploaded the row, and an hour had passed. */
    const syncAndWait = async () => {
      await testDb.run('UPDATE daily_progress SET pendingSync = 0')
      vi.setSystemTime(new Date(2026, 8, 10, 13))
    }

    it('queues a changed step count, stamped with when it changed', async () => {
      await recordToday(3000, 6000)
      expect(await syncFields()).toEqual([{ updatedAt: now(), pendingSync: 1 }])

      await syncAndWait()
      await recordToday(3500, 6000)

      expect(await syncFields()).toEqual([{ updatedAt: now(), pendingSync: 1 }])
    })

    it('leaves the row alone when a step reading changes nothing', async () => {
      await recordToday(3000, 6000)
      const recordedAt = now()
      await syncAndWait()

      await recordToday(3000, 6000)

      expect(await syncFields()).toEqual([{ updatedAt: recordedAt, pendingSync: 0 }])
    })

    it('queues the Draw', async () => {
      await recordToday(6500, 6000)
      await syncAndWait()

      await recordDraw('quati', 'caatinga')

      expect(await syncFields()).toEqual([{ updatedAt: now(), pendingSync: 1 }])
    })
  })

  describe('recordDraw', () => {
    it('collects the animal and spends the Draw', async () => {
      await recordToday(6500, 6000)

      expect(await recordDraw('quati', 'caatinga')).toBe(true)

      expect(await animals()).toEqual([{ speciesId: 'quati', method: 'draw', biomeId: 'caatinga', localDate: TODAY }])
      expect((await getTodayProgress()).drawCompleted).toBe(true)
    })

    it('collects nothing the second time in a day', async () => {
      await recordToday(6500, 6000)
      await recordDraw('quati', 'caatinga')

      expect(await recordDraw('jaguar', 'caatinga')).toBe(false)

      expect(await animals()).toHaveLength(1)
    })

    it('collects nothing before the goal is met, leaving the Draw for later', async () => {
      await recordToday(100, 6000)

      expect(await recordDraw('quati', 'caatinga')).toBe(false)

      expect(await animals()).toEqual([])
      expect((await getTodayProgress()).drawCompleted).toBe(false)
    })

    it('never spends the Draw of a past day', async () => {
      await recordSteps([{ date: '2026-09-09', steps: 7000 }, { date: TODAY, steps: 100 }], 6000)

      expect(await recordDraw('quati', 'caatinga')).toBe(false)

      expect(await animals()).toEqual([])
    })

    it('keeps no animal when the Draw cannot be marked as spent', async () => {
      await recordToday(6500, 6000)
      await testDb.execute(
        "CREATE TRIGGER fail_draw BEFORE UPDATE OF drawCompleted ON daily_progress BEGIN SELECT RAISE(ABORT, 'disk full'); END",
      )

      await expect(recordDraw('quati', 'caatinga')).rejects.toThrow('disk full')

      expect(await animals()).toEqual([])
    })
  })
})

describe('dailyProgressRepo at UTC−3 (America/Sao_Paulo)', () => {
  beforeAll(() => {
    vi.stubEnv('TZ', 'America/Sao_Paulo')
  })

  afterAll(() => {
    vi.unstubAllEnvs()
  })

  beforeEach(async () => {
    testDb = await createTestDb()
    vi.useFakeTimers({ toFake: ['Date'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps one Draw per local day across the 21:00 local (00:00 UTC) boundary', async () => {
    vi.setSystemTime(new Date('2026-09-10T23:00:00.000Z')) // 20:00 local, Sept 10
    await recordSteps([{ date: '2026-09-10', steps: 7000 }], 6000)
    expect(await recordDraw('quati', 'caatinga')).toBe(true)

    vi.setSystemTime(new Date('2026-09-11T00:30:00.000Z')) // 21:30 local, still Sept 10
    expect(await getTodayProgress()).toMatchObject({ date: '2026-09-10', drawCompleted: true })
    expect(await recordDraw('quati', 'caatinga')).toBe(false)

    vi.setSystemTime(new Date('2026-09-11T03:00:00.000Z')) // 00:00 local, Sept 11
    expect(await getTodayProgress()).toMatchObject({ date: '2026-09-11', drawCompleted: false })
  })
})
