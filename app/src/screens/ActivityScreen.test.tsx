import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import { useDailyProgressStore } from '../stores/dailyProgressStore'
import { ActivityScreen } from './ActivityScreen'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../data/stepProvider', () => ({}))
vi.mock('../data/dailyProgressRepo', () => ({}))
vi.mock('../data/collectionRepo', () => ({}))

describe('ActivityScreen', () => {
  let container: HTMLDivElement
  let root: Root
  const refresh = vi.fn()

  beforeEach(() => {
    refresh.mockReset().mockResolvedValue(undefined)
    useDailyProgressStore.setState({
      healthAvailable: true,
      authorized: true,
      progress: { date: '2026-09-10', steps: 3200, goalMet: false, drawCompleted: false },
      refresh,
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root.render(<ActivityScreen />))
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('refreshes steps when opened', () => {
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('disables the Draw button while a Draw is being saved', () => {
    const drawButton = () => [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Draw'))
    act(() => useDailyProgressStore.setState((s) => ({ progress: { ...s.progress, goalMet: true }, drawing: false })))
    expect(drawButton()?.disabled).toBe(false)

    act(() => useDailyProgressStore.setState({ drawing: true }))
    expect(drawButton()?.disabled).toBe(true)
  })
})
