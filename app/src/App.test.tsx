import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import './i18n'
import App from './App'
import { DEFAULT_DISPLAY_PREFERENCES } from './domain/types'
import { useBiomeStore } from './stores/biomeStore'
import { useDailyProgressStore } from './stores/dailyProgressStore'
import { useFocusSessionStore } from './stores/focusSessionStore'
import { useNavigationStore } from './stores/navigationStore'
import { useSettingsStore } from './stores/settingsStore'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const { appStateListeners } = vi.hoisted(() => ({ appStateListeners: new Set<(isActive: boolean) => void>() }))
vi.mock('./data/appLifecycle', () => ({
  onAppStateChange: (callback: (isActive: boolean) => void) => {
    appStateListeners.add(callback)
    return () => appStateListeners.delete(callback)
  },
  canTellScreenOffFromAppSwitch: () => true,
  timeInOtherAppsMs: async () => 0,
}))
vi.mock('./data/collectionRepo', () => ({ listCollectedEntries: vi.fn().mockResolvedValue([]) }))
vi.mock('./data/focusSessionRepo', () => ({}))
vi.mock('./data/settingsRepo', () => ({}))
vi.mock('./data/dailyProgressRepo', () => ({}))
vi.mock('./data/stepProvider', () => ({}))
// The Settings screen reads the real database; these tests only check that the shell navigates there.
vi.mock('./screens/SettingsScreen', () => ({ SettingsScreen: () => <div data-testid="settings" /> }))
vi.mock('@capacitor/app', () => ({
  App: { addListener: () => Promise.resolve({ remove: vi.fn() }) },
}))

beforeEach(() => {
  appStateListeners.clear()
  useDailyProgressStore.setState({ refresh: vi.fn().mockResolvedValue(undefined) })
})

describe('App while a focus session runs', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    useSettingsStore.setState({ load: vi.fn().mockResolvedValue(undefined), loaded: true, display: DEFAULT_DISPLAY_PREFERENCES })
    useBiomeStore.setState({ load: vi.fn().mockResolvedValue(undefined), loaded: true, homeBiome: 'atlantic-forest', earned: 120, spent: 100 })
    useFocusSessionStore.setState({
      recover: vi.fn().mockResolvedValue(undefined),
      status: 'running',
      plannedDurationSeconds: 1500,
      remainingSeconds: 754,
      growingArchetype: 'palm',
    })
    useNavigationStore.setState({ tab: 'focus' })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root.render(<App />))
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const navButton = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('nav button')].find((b) => b.textContent === label)!
  const pill = () => container.querySelector<HTMLButtonElement>('button[aria-label^="Focus session running"]')

  it('recovers a session the process was killed during on launch', () => {
    expect(useFocusSessionStore.getState().recover).toHaveBeenCalledOnce()
  })

  it('keeps the menu and shows no pill on the Focus tab itself', () => {
    expect(container.querySelector('nav')).not.toBeNull()
    expect(pill()).toBeNull()
  })

  it('shows a timer pill on every other tab, and tapping it returns to Focus', async () => {
    await act(async () => navButton('Collection').click())

    expect(pill()?.textContent).toContain('12:34')
    expect(pill()?.getAttribute('aria-label')).toBe('Focus session running, 12:34 left. Go to Focus.')

    await act(async () => pill()!.click())
    expect(useNavigationStore.getState().tab).toBe('focus')
    expect(container.querySelector('[role="timer"]')?.textContent).toBe('12:34')
  })

  it('shows the pill under the header, apart from the bottom nav', async () => {
    await act(async () => navButton('Collection').click())

    expect(container.querySelector('nav')?.contains(pill())).toBe(false)
    expect(container.querySelector('header')?.nextElementSibling?.contains(pill())).toBe(true)
  })

  it('hides the pill when the user turned it off', async () => {
    useSettingsStore.setState({ display: { ...DEFAULT_DISPLAY_PREFERENCES, timerPill: false } })
    await act(async () => navButton('Collection').click())

    expect(pill()).toBeNull()
  })
})

describe('App header points', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    useSettingsStore.setState({ load: vi.fn().mockResolvedValue(undefined), loaded: true, display: DEFAULT_DISPLAY_PREFERENCES })
    useBiomeStore.setState({ load: vi.fn().mockResolvedValue(undefined), loaded: true, homeBiome: 'atlantic-forest', earned: 120, spent: 100 })
    useFocusSessionStore.setState({ recover: vi.fn().mockResolvedValue(undefined), status: 'idle' })
    useNavigationStore.setState({ tab: 'focus' })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root.render(<App />))
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const chip = () => container.querySelector<HTMLButtonElement>('header button[aria-label$="points"]')
  const number = () => chip()!.querySelector('[aria-hidden]:not(svg)')!

  it('shows the balance next to the biome badge, labelled for screen readers', () => {
    expect(chip()?.getAttribute('aria-label')).toBe('20 points')
    expect(chip()?.textContent).toBe('20')
    expect(container.querySelector('header')?.textContent).toContain('Atlantic Forest')
  })

  it('animates the number only when the balance changes', async () => {
    expect(number().classList.contains('points-bump')).toBe(false)

    await act(async () => useBiomeStore.setState({ earned: 130 }))

    expect(chip()?.getAttribute('aria-label')).toBe('30 points')
    expect(number().classList.contains('points-bump')).toBe(true)
  })

  it('opens Settings when tapped', async () => {
    await act(async () => chip()!.click())

    expect(useNavigationStore.getState().tab).toBe('settings')
  })
})

describe('App step recording', () => {
  let root: Root
  const refresh = () => useDailyProgressStore.getState().refresh
  const setActive = (isActive: boolean) => act(async () => appStateListeners.forEach((listener) => listener(isActive)))

  const renderApp = async (loadSettings: () => Promise<void>, loadBiomes: () => Promise<void>) => {
    useSettingsStore.setState({ load: loadSettings, loaded: true, display: DEFAULT_DISPLAY_PREFERENCES })
    useBiomeStore.setState({ load: loadBiomes, loaded: true, homeBiome: 'atlantic-forest', earned: 0, spent: 0 })
    useFocusSessionStore.setState({ recover: vi.fn().mockResolvedValue(undefined), status: 'idle' })
    useNavigationStore.setState({ tab: 'focus' })
    root = createRoot(document.createElement('div'))
    await act(async () => root.render(<App />))
  }

  afterEach(() => {
    act(() => root.unmount())
  })

  it('reads steps on launch without opening Activity, once settings and Biomes are loaded', async () => {
    let settingsLoaded = () => {}
    let biomesLoaded = () => {}
    await renderApp(
      () => new Promise((resolve) => (settingsLoaded = resolve)),
      () => new Promise((resolve) => (biomesLoaded = resolve)),
    )

    await act(async () => settingsLoaded())
    expect(refresh()).not.toHaveBeenCalled()

    await act(async () => biomesLoaded())
    expect(refresh()).toHaveBeenCalledOnce()
  })

  it('reads steps again whenever the app comes back to the foreground, on any tab', async () => {
    await renderApp(async () => {}, async () => {})

    await setActive(false)
    expect(refresh()).toHaveBeenCalledTimes(1)

    await setActive(true)
    expect(refresh()).toHaveBeenCalledTimes(2)
  })
})
