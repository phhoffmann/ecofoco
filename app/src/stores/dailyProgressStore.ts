import { create } from 'zustand'
import { getLastRecordedDay, getTodayProgress, recordDraw, recordSteps } from '../data/dailyProgressRepo'
import { localDateKey } from '../data/localDate'
import {
  getStepsOn,
  isHealthAvailable,
  isStepsAuthorized,
  requestStepsAuthorization,
  writeTestSteps,
} from '../data/stepProvider'
import { canDraw, daysToRecord } from '../domain/dailyProgress'
import { pickRandomSpecies } from '../domain/draw'
import type { DailyProgress } from '../domain/types'
import { activeBiome, refreshPoints } from './biomeStore'
import { useCollectionStore } from './collectionStore'
import { useSettingsStore } from './settingsStore'

interface DailyProgressState {
  healthAvailable: boolean | null
  authorized: boolean
  progress: DailyProgress
  loading: boolean
  /** A Draw is being saved; its button waits. */
  drawing: boolean
  error: string | null
  /** Records today's steps, and those of any day missed since the last reading. */
  refresh: () => Promise<void>
  connect: () => Promise<void>
  draw: () => Promise<void>
  simulateSteps: (count: number) => Promise<void>
}

/** Reads and saves the steps of every day still to record. A past day earns its Points, never a Draw. */
async function recordUnreadDays(): Promise<void> {
  // The default StepGoal, in place until settings load, could award a day the user's own goal would not.
  if (!useSettingsStore.getState().loaded) await useSettingsStore.getState().load()
  const today = localDateKey()
  const dates = daysToRecord(await getLastRecordedDay(today), today)
  const days = await Promise.all(dates.map(async (date) => ({ date, steps: await getStepsOn(date) })))
  await recordSteps(days, useSettingsStore.getState().stepGoal)
}

export const useDailyProgressStore = create<DailyProgressState>((set, get) => {
  /** Runs a Health Connect task with the loading flag up, keeping any failure as the error to show. */
  async function withLoading(task: () => Promise<void>) {
    set({ loading: true, error: null })
    try {
      await task()
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) })
    } finally {
      set({ loading: false })
    }
  }

  return {
    healthAvailable: null,
    authorized: false,
    progress: { date: '', steps: 0, goalMet: false, drawCompleted: false },
    loading: false,
    drawing: false,
    error: null,

    refresh: () =>
      withLoading(async () => {
        const available = await isHealthAvailable()
        const authorized = available && (await isStepsAuthorized())
        set({ healthAvailable: available, authorized })
        if (authorized) await recordUnreadDays()
        set({ progress: await getTodayProgress() })
        // A StepGoal may have just been met, which earns points.
        if (authorized) void refreshPoints().catch(() => {})
      }),

    connect: () =>
      withLoading(async () => {
        const granted = await requestStepsAuthorization()
        set({ authorized: granted })
        if (granted) await get().refresh()
      }),

    draw: async () => {
      const { progress, drawing } = get()
      if (drawing || !canDraw(progress)) return
      set({ drawing: true, error: null })
      try {
        const biome = activeBiome()
        const species = pickRandomSpecies('animal', biome)
        const drawn = await recordDraw(species.id, biome)
        if (!drawn) {
          // The screen was out of date, such as yesterday's goal after midnight: show today instead.
          await get().refresh()
          return
        }
        set({ progress: await getTodayProgress() })
        // A Draw earns no points itself: the day's points come from meeting the StepGoal.
        await useCollectionStore.getState().reveal(species, 0)
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) })
      } finally {
        set({ drawing: false })
      }
    },

    simulateSteps: (count) =>
      withLoading(async () => {
        await writeTestSteps(count)
        set({ authorized: true })
        await get().refresh()
      }),
  }
})
