import { create } from 'zustand'
import { canTellScreenOffFromAppSwitch, isScreenInUse, onAppStateChange, timeInOtherAppsMs } from '../data/appLifecycle'
import {
  clearActiveFocusSessionBackgrounded,
  completeFocusSession,
  failFocusSession,
  getActiveFocusSession,
  markActiveFocusSessionBackgrounded,
  saveActiveFocusSession,
  type SavedActiveFocusSession,
} from '../data/focusSessionRepo'
import { focusSessionPoints } from '../domain/biome'
import { pickRandomSpecies } from '../domain/draw'
import { computeRemainingSeconds, hasLeftTooLong, LEAVE_GRACE_MS } from '../domain/focusSession'
import { speciesById, type PlantArchetype, type Species } from '../domain/species'
import type { FocusFailReason } from '../domain/types'
import { activeBiome, refreshPoints } from './biomeStore'
import { useCollectionStore } from './collectionStore'

/** Where the Focus screen is; a recorded FocusSession is only ever completed or failed. */
export type FocusScreenStatus = 'idle' | 'running' | 'completed' | 'failed'

interface FocusSessionState {
  status: FocusScreenStatus
  plannedDurationSeconds: number
  remainingSeconds: number
  /** Shape the Sprout grows into while running: the archetype of the plant this session will collect. */
  growingArchetype: PlantArchetype | null
  resultSpecies: Species | null
  /** Why the last session failed, for the failure copy. */
  failReason: FocusFailReason | null
  start: (durationSeconds: number) => Promise<void>
  fail: (reason: FocusFailReason) => Promise<void>
  /** On launch: resume a session the process died during, or fail it if its time ran out meanwhile. */
  recover: () => Promise<void>
  reset: () => void
}

// How often to re-check time in other apps while backgrounded, so leaving fails promptly
// even if the user never comes back.
const AWAY_CHECK_INTERVAL_MS = 1_000

let active: SavedActiveFocusSession | null = null
// The session's end is written only after its start, so ending it can't be undone by a late save.
let saving: Promise<void> = Promise.resolve()
let tickHandle: ReturnType<typeof setInterval> | null = null
let awayCheckHandle: ReturnType<typeof setInterval> | null = null
let backgroundedThisSession = false

/** Queues a write to the active session after the ones before it. */
function persist(write: () => Promise<void>) {
  saving = saving.catch(() => {}).then(write)
}

function clearTick() {
  if (tickHandle !== null) {
    clearInterval(tickHandle)
    tickHandle = null
  }
}

function clearAwayCheck() {
  if (awayCheckHandle !== null) {
    clearInterval(awayCheckHandle)
    awayCheckHandle = null
  }
}

async function failIfLeftTooLong(): Promise<void> {
  if (useFocusSessionStore.getState().status !== 'running') return
  if (hasLeftTooLong(await timeInOtherAppsMs())) await useFocusSessionStore.getState().fail('left_app')
}

const IDLE = {
  status: 'idle',
  plannedDurationSeconds: 0,
  remainingSeconds: 0,
  growingArchetype: null,
  resultSpecies: null,
  failReason: null,
} as const

export const useFocusSessionStore = create<FocusSessionState>((set, get) => {
  /** Runs the session's clock from its wall-clock start, whether just started or recovered. */
  function run(session: SavedActiveFocusSession, species: Species) {
    clearTick()
    clearAwayCheck()
    active = session
    backgroundedThisSession = false
    const startedAt = Date.parse(session.startedAt)
    const tick = () => computeRemainingSeconds(startedAt, session.plannedDurationSeconds, Date.now())
    set({
      status: 'running',
      plannedDurationSeconds: session.plannedDurationSeconds,
      remainingSeconds: tick(),
      growingArchetype: species.archetype as PlantArchetype,
      resultSpecies: null,
      failReason: null,
    })

    tickHandle = setInterval(async () => {
      const remaining = tick()
      set({ remainingSeconds: remaining })
      if (remaining > 0) return

      clearTick()
      // Timers can stall in the background: don't let a timer that ran out while the user
      // was in another app complete the session before the away check fails it.
      if (backgroundedThisSession) await failIfLeftTooLong()
      if (get().status !== 'running') return
      clearAwayCheck()
      active = null
      await saving.catch(() => {})
      try {
        await completeFocusSession({ ...session, biomeId: session.biomeId ?? activeBiome() })
      } catch {
        active = session
        return
      }
      set({ status: 'completed', resultSpecies: species })
      void refreshPoints().catch(() => {})
      await useCollectionStore.getState().reveal(species, focusSessionPoints(session.plannedDurationSeconds))
    }, 250)
  }

  /** Shows the failure, then records it once any pending write of the session has landed. */
  async function endFailed(session: SavedActiveFocusSession, reason: FocusFailReason) {
    // Flip the status before awaiting, so concurrent callers can't record the failure twice.
    set({ ...IDLE, status: 'failed', plannedDurationSeconds: session.plannedDurationSeconds, failReason: reason })
    await saving.catch(() => {})
    await failFocusSession(session.startedAt, session.plannedDurationSeconds, reason)
  }

  return {
    ...IDLE,

    start: async (durationSeconds) => {
      // Drawn up front so the Sprout can grow into its shape; only collected if the session completes.
      const biomeId = activeBiome()
      const species = pickRandomSpecies('plant', biomeId)
      const session = {
        startedAt: new Date().toISOString(),
        plannedDurationSeconds: durationSeconds,
        speciesId: species.id,
        biomeId,
      }
      run(session, species)
      persist(() => saveActiveFocusSession(session))
      await saving
    },

    fail: async (reason) => {
      if (get().status !== 'running' || !active) return
      const session = active
      active = null
      clearTick()
      clearAwayCheck()
      await endFailed(session, reason)
    },

    recover: async () => {
      if (get().status !== 'idle') return
      const session = await getActiveFocusSession()
      if (!session || get().status !== 'idle') return
      const found = speciesById(session.speciesId)
      const species = found?.type === 'plant' ? found : undefined
      const { backgrounded } = session
      if (backgrounded?.screenOn && Date.now() - Date.parse(backgrounded.at) > LEAVE_GRACE_MS) {
        await endFailed(session, 'left_app')
        return
      }
      const remaining = computeRemainingSeconds(Date.parse(session.startedAt), session.plannedDurationSeconds, Date.now())
      if (species && remaining > 0) {
        run(session, species)
        if (backgrounded) persist(clearActiveFocusSessionBackgrounded)
        return
      }
      // Its time ran out while the process was dead, so nobody saw it through: it can't count as
      // completed. A species dropped from the catalog can't be grown either.
      await endFailed(session, 'closed')
    },

    reset: () => {
      clearTick()
      clearAwayCheck()
      active = null
      set(IDLE)
    },
  }
})

// Turning the screen off or locking the phone keeps the session running; only time spent in
// other apps beyond the grace period fails it. Builds that can't tell the two apart (web/dev)
// fail as soon as the app is backgrounded.
onAppStateChange((isActive) => {
  const { status, fail } = useFocusSessionStore.getState()
  if (status !== 'running') return

  if (!canTellScreenOffFromAppSwitch()) {
    if (!isActive) void fail('left_app')
    return
  }

  if (isActive) {
    clearAwayCheck()
    void failIfLeftTooLong()
    persist(clearActiveFocusSessionBackgrounded)
  } else {
    backgroundedThisSession = true
    const at = new Date().toISOString()
    persist(async () => markActiveFocusSessionBackgrounded(at, await isScreenInUse()))
    clearAwayCheck()
    awayCheckHandle = setInterval(() => void failIfLeftTooLong(), AWAY_CHECK_INTERVAL_MS)
  }
})
