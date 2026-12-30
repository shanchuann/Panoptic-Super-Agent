/** One lazy owner of the pond's rendering resources. No work is scheduled for hidden backgrounds. */
import { observeWater } from './water-input.ts'
import type { PondAppearance } from './preference.ts'
import { recordFeeding, syncRuntimeFish } from './school.ts'
import type { PondFish } from './school.ts'
import type { loadScene } from './surface.ts'
import type { WaterGesture } from './simulation.ts'

/** Only the independent settings preview reports the optional scene's availability. */
export type PondStatus = 'loading' | 'ready' | 'reduced' | 'forced' | 'unavailable'

type Scene = Awaited<ReturnType<typeof loadScene>>

/** Controls for one mounted graph or preview. */
export type PondHandle = {
  update: (active: boolean, settings: PondAppearance, school?: PondSchoolView) => void
  tapCenter: () => void
  dispose: () => void
}

/** Structural school snapshot; revision bumps only when rendered fish change. */
export type PondSchoolView = { revision: number; fish: readonly PondFish[] }

function idle(start: () => void) {
  if (typeof window.requestIdleCallback === 'function') {
    const request = window.requestIdleCallback(start, { timeout: 1200 })
    return () => { window.cancelIdleCallback(request) }
  }
  const timer = window.setTimeout(start, 32)
  return () => { window.clearTimeout(timer) }
}

/**
 * Defer the optional scene until the visible graph has space for it.
 * @param layer - An empty element whose children are exclusively owned by this attachment.
 * @param seed - A stable local label used solely to seed the scene.
 * @param onStatus - Reports readiness or an unavailable optional renderer.
 * @returns Controls for prop changes and teardown, or nothing without observer support.
 */
export function attachGraphPond(
  layer: HTMLElement, seed: string, onStatus?: (status: PondStatus) => void,
): PondHandle | undefined {
  const stage = layer.parentElement
  if (!stage || !('IntersectionObserver' in window) || !('ResizeObserver' in window) || !('matchMedia' in window)) {
    onStatus?.('unavailable')
    return
  }
  const controller = new AbortController()
  const { signal } = controller
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const forced = matchMedia('(forced-colors: active)')
  let width = 0
  let height = 0
  let visible = false
  let active = false
  let force2D = false
  let prior: number | undefined
  let frame: number | undefined
  let request: AbortController | undefined
  let cancelIdle: (() => void) | undefined
  let settings: PondAppearance | undefined
  let fish: readonly PondFish[] | undefined
  let revision = -1
  let scene: Scene | undefined
  let status: PondStatus | undefined
  let failed = false
  const available = () => !signal.aborted && visible && active && !document.hidden && !forced.matches &&
    width > 0 && height > 0 && settings !== undefined && settings.transparency < 100
  const still = () => reduced.matches || settings?.paused === true
  const interactive = () => !!scene && available() && !still()
  const resetInput = observeWater(stage, layer, interactive, input, signal)
  const hooks = { feeding: recordFeeding, stats: syncRuntimeFish }

  function report(value: PondStatus): void {
    if (value === status || signal.aborted) return
    status = value
    onStatus?.(value)
  }

  function stop(): void {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = prior = undefined
    cancelIdle?.()
    cancelIdle = undefined
    request?.abort()
    request = undefined
    resetInput()
  }

  function release(): void {
    stop()
    const previous = scene
    scene = undefined
    delete layer.dataset.pondReady
    layer.replaceChildren()
    previous?.dispose()
  }

  function fallback(gpu: boolean): void {
    release()
    if (gpu && !force2D) {
      force2D = true
      schedule()
    } else {
      failed = true
      report('unavailable')
    }
  }

  function input(gesture: WaterGesture, x: number, y: number) {
    if (!scene || !interactive()) return
    try {
      scene.input(gesture, x, y)
    } catch {
      // Optional water gestures must never fail a project action.
      fallback(scene.kind === 'webgl2')
    }
  }

  function draw(now?: number): void {
    frame = undefined
    if (!scene || !settings || !available()) return
    if (now === undefined || prior === undefined || now - prior >= 1000 / settings.fps - 0.25) {
      const elapsed = now === undefined || prior === undefined ? 0 : Math.min((now - prior) / 1000, 0.05)
      try {
        scene.frame(settings, width, height, elapsed, reduced.matches)
      } catch {
        // Discard a lost display and its queues. Never replay a previous gesture.
        fallback(scene.kind === 'webgl2')
        return
      }
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the scene can be released while this frame is queued.
      if (!scene || signal.aborted) return
      if (layer.dataset.pondReady === undefined) layer.dataset.pondReady = ''
      report(reduced.matches ? 'reduced' : 'ready')
      prior = now
    }
    if (!still()) frame = requestAnimationFrame(draw)
  }

  async function begin(season: PondAppearance['season']): Promise<void> {
    if (!available()) return
    const next = new AbortController()
    request = next
    report('loading')
    try {
      const module = await import('./surface.ts')
      if (next.signal.aborted) return
      const holder: { scene?: Scene } = {}
      const lost = () => {
        if (scene && scene === holder.scene) fallback(scene.kind === 'webgl2')
      }
      const mounted = await module.loadScene(seed, season, next.signal, force2D, lost, fish, hooks)
      holder.scene = mounted
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- aborts can arrive while the scene awaits.
      if (next.signal.aborted || !available() || request !== next) {
        mounted.dispose()
        return
      }
      request = undefined
      scene = mounted
      layer.replaceChildren(...mounted.layers)
      schedule()
    } catch {
      // Only the latest request owns the preview. A failed decode leaves the graph usable.
      if (!next.signal.aborted) fallback(false)
    }
  }

  function schedule(): void {
    if (!available()) {
      stop()
      if (forced.matches) report('forced')
      return
    }
    if (failed) {
      report('unavailable')
      return
    }
    if (!scene) {
      if (!request && !cancelIdle) {
        cancelIdle = idle(() => {
          cancelIdle = undefined
          if (settings) void begin(settings.season)
        })
      }
    } else if (still()) {
      stop()
      draw()
    } else {
      frame ??= requestAnimationFrame(draw)
    }
  }

  const visibility = new IntersectionObserver((entries) => {
    visible = entries.at(-1)?.isIntersecting === true
    schedule()
  })
  const size = new ResizeObserver((entries) => {
    const box = entries.at(-1)?.contentRect
    if (!box || (box.width === width && box.height === height)) return
    width = box.width
    height = box.height
    schedule()
  })
  size.observe(layer)
  visibility.observe(layer)
  document.addEventListener('visibilitychange', schedule, { signal })
  window.addEventListener('resize', schedule, { signal })
  forced.addEventListener('change', schedule, { signal })
  reduced.addEventListener('change', schedule, { signal })
  return {
    update(enabled, appearance, school) {
      if (signal.aborted) return
      if (settings?.season !== appearance.season || appearance.transparency === 100) {
        release()
        failed = false
      }
      if (school !== undefined && school.revision !== revision) {
        revision = school.revision
        fish = school.fish
        if (scene !== undefined || request !== undefined || cancelIdle !== undefined) release()
      }
      active = enabled
      settings = appearance
      schedule()
    },
    tapCenter() { input('tap', width / 2, height / 2) },
    dispose() {
      if (signal.aborted) return
      controller.abort()
      size.disconnect()
      visibility.disconnect()
      release()
    },
  }
}
