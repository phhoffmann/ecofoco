import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Health Connect as the plugin exposes it, holding step samples by the time they were taken. */
const { health, samples, reveal } = vi.hoisted(() => {
  const samples: { at: Date; steps: number }[] = []
  return {
    samples,
    reveal: vi.fn(),
    health: {
      isAvailable: vi.fn(),
      checkAuthorization: vi.fn(),
      requestAuthorization: vi.fn(),
      queryAggregated: vi.fn(async ({ startDate, endDate }: { startDate: string; endDate: string }) => {
        const inRange = samples.filter(({ at }) => at >= new Date(startDate) && at < new Date(endDate))
        // Like Health Connect, a bucket with no data is left out rather than returned as zero.
        return { samples: inRange.length ? [{ value: inRange.reduce((sum, s) => sum + s.steps, 0) }] : [] }
      }),
    },
  }
})

let testDb: TestDb
vi.mock('@capgo/capacitor-health', () => ({ Health: health }))
vi.mock('../data/db', () => ({ getDb: () => Promise.resolve(testDb) }))
vi.mock('./collectionStore', () => ({ useCollectionStore: { getState: () => ({ reveal }) } }))

import '../i18n'
import { setStepGoal } from '../data/settingsRepo'
import { createTestDb, type TestDb } from '../data/testing/sqliteTestDb'
import { useBiomeStore } from './biomeStore'
import { useDailyProgressStore } from './dailyProgressStore'
import { useSettingsStore } from './settingsStore'

const store = () => useDailyProgressStore.getState()
const initialState = useDailyProgressStore.getInitialState()
const walk = (month: number, day: number, steps: number, hour = 10) =>
  samples.push({ at: new Date(2026, month - 1, day, hour), steps })
const goTo = (month: number, day: number, hour = 12) => vi.setSystemTime(new Date(2026, month - 1, day, hour))
const authorize = (granted: boolean) => {
  const status = { readAuthorized: granted ? ['steps'] : [] }
  health.checkAuthorization.mockResolvedValue(status)
  health.requestAuthorization.mockResolvedValue(status)
}
const recordedDays = async () =>
  (await testDb.query('SELECT date, steps, points FROM daily_progress ORDER BY date')).values
const animals = async () => (await testDb.query('SELECT * FROM collected_entries')).values

beforeEach(async () => {
  testDb = await createTestDb()
  samples.length = 0
  reveal.mockReset().mockResolvedValue(undefined)
  health.isAvailable.mockReset().mockResolvedValue({ available: true })
  authorize(true)
  vi.useFakeTimers({ toFake: ['Date'] })
  goTo(9, 10)
  useDailyProgressStore.setState(initialState, true)
  useSettingsStore.setState(useSettingsStore.getInitialState(), true)
  useBiomeStore.setState(useBiomeStore.getInitialState(), true)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('refresh', () => {
  it('shows stored progress without reading steps when Health Connect is unavailable', async () => {
    health.isAvailable.mockResolvedValue({ available: false })

    await store().refresh()

    expect(store()).toMatchObject({ healthAvailable: false, authorized: false, error: null, loading: false })
    expect(store().progress).toMatchObject({ date: '2026-09-10', steps: 0 })
    expect(await recordedDays()).toEqual([])
  })

  it("records today's steps and adds the points to the balance", async () => {
    walk(9, 10, 2500, 0)
    walk(9, 10, 4000, 11)

    await store().refresh()

    expect(store().progress).toEqual({ date: '2026-09-10', steps: 6500, goalMet: true, drawCompleted: false })
    await vi.waitFor(() => expect(useBiomeStore.getState().earned).toBe(20))
  })

  it("uses the user's own step goal even when settings were not loaded yet", async () => {
    await setStepGoal(10000)
    walk(9, 10, 6500)

    await store().refresh()

    expect(store().progress.goalMet).toBe(false)
  })

  it('pays nothing for days before the first reading', async () => {
    walk(9, 8, 9000)
    walk(9, 9, 9000)
    walk(9, 10, 100)

    await store().refresh()

    expect(await recordedDays()).toEqual([{ date: '2026-09-10', steps: 100, points: 0 }])
  })

  it('recovers the points of missed days, including the one last read before its goal was met', async () => {
    walk(9, 10, 3000)
    await store().refresh()
    walk(9, 10, 4000, 20)
    walk(9, 12, 8000)
    goTo(9, 13)

    await store().refresh()

    expect(await recordedDays()).toEqual([
      { date: '2026-09-10', steps: 7000, points: 20 },
      { date: '2026-09-11', steps: 0, points: 0 },
      { date: '2026-09-12', steps: 8000, points: 20 },
      { date: '2026-09-13', steps: 0, points: 0 },
    ])
    await vi.waitFor(() => expect(useBiomeStore.getState().earned).toBe(40))
  })

  it('lets the Draw of a missed day expire', async () => {
    await store().refresh()
    walk(9, 10, 7000, 20)
    goTo(9, 11)

    await store().refresh()
    await store().draw()

    expect(store().progress).toMatchObject({ date: '2026-09-11', goalMet: false })
    expect(await animals()).toEqual([])
  })

  it('does not award past days again when the step goal is lowered', async () => {
    walk(9, 10, 5000)
    await store().refresh()
    goTo(9, 11)
    await store().refresh()

    await useSettingsStore.getState().setStepGoal(4000)
    await store().refresh()

    expect(await recordedDays()).toEqual([
      { date: '2026-09-10', steps: 5000, points: 0 },
      { date: '2026-09-11', steps: 0, points: 0 },
    ])
  })

  it('saves nothing when one day cannot be read, so the next refresh retries them all', async () => {
    await store().refresh()
    walk(9, 10, 7000, 20)
    goTo(9, 11)
    health.queryAggregated.mockRejectedValueOnce(new Error('rate limited'))

    await store().refresh()
    expect(store()).toMatchObject({ error: 'rate limited', loading: false })
    expect(await recordedDays()).toEqual([{ date: '2026-09-10', steps: 0, points: 0 }])

    await store().refresh()
    expect(store().error).toBeNull()
    expect(await recordedDays()).toMatchObject([{ date: '2026-09-10', points: 20 }, { date: '2026-09-11' }])
  })

  it('counts each step once when two refreshes overlap', async () => {
    walk(9, 10, 6500)

    await Promise.all([store().refresh(), store().refresh()])

    expect(await recordedDays()).toEqual([{ date: '2026-09-10', steps: 6500, points: 20 }])
  })
})

describe('refresh across a daylight saving change', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('reads each local day from its own midnight', async () => {
    vi.stubEnv('TZ', 'America/New_York') // 25-hour day on 2026-11-01
    goTo(11, 1, 8)
    await store().refresh()
    walk(11, 1, 6500, 23)
    walk(11, 2, 300, 0)
    goTo(11, 2)

    await store().refresh()

    expect(await recordedDays()).toEqual([
      { date: '2026-11-01', steps: 6500, points: 20 },
      { date: '2026-11-02', steps: 300, points: 0 },
    ])
  })
})

describe('connect', () => {
  it('requests authorization and records steps on success', async () => {
    walk(9, 10, 100)

    await store().connect()

    expect(store()).toMatchObject({ authorized: true, progress: { steps: 100 } })
  })

  it('reads no steps when the user denies authorization', async () => {
    authorize(false)

    await store().connect()

    expect(store().authorized).toBe(false)
    expect(await recordedDays()).toEqual([])
  })
})

describe('draw', () => {
  it('does nothing before the step goal is met', async () => {
    await store().refresh()

    await store().draw()

    expect(await animals()).toEqual([])
    expect(reveal).not.toHaveBeenCalled()
  })

  it('collects one animal, revealed once and worth no points of its own', async () => {
    walk(9, 10, 6500)
    await store().refresh()

    await store().draw()

    expect(await animals()).toMatchObject([{ method: 'draw', biomeId: 'atlantic-forest' }])
    expect(store()).toMatchObject({ drawing: false, progress: { drawCompleted: true } })
    expect(reveal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'animal' }), 0)
  })

  it('collects one animal when the button is tapped twice', async () => {
    walk(9, 10, 6500)
    await store().refresh()

    await Promise.all([store().draw(), store().draw()])

    expect(await animals()).toHaveLength(1)
    expect(reveal).toHaveBeenCalledOnce()
  })

  it("shows today instead of drawing when the screen still has yesterday's goal", async () => {
    walk(9, 10, 6500)
    await store().refresh()
    goTo(9, 11)

    await store().draw()

    expect(await animals()).toEqual([])
    expect(reveal).not.toHaveBeenCalled()
    expect(store()).toMatchObject({ drawing: false, progress: { date: '2026-09-11', goalMet: false } })
  })

  it('shows the error and stays available when saving fails', async () => {
    walk(9, 10, 6500)
    await store().refresh()
    vi.spyOn(testDb, 'executeSet').mockRejectedValueOnce(new Error('disk full'))

    await store().draw()
    expect(store()).toMatchObject({ error: 'disk full', drawing: false })
    expect(await animals()).toEqual([])

    await store().draw()
    expect(await animals()).toHaveLength(1)
  })
})
