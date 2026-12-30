// @vitest-environment jsdom
/** Browser scheduling and failure isolation around the single graph surface. */
import { afterEach, expect, it, vi } from 'vitest'
import { attachGraphPond } from '../src/client/graph-pond/renderer.ts'
import { loadScene } from '../src/client/graph-pond/surface.ts'
import { defaultAppearance } from '../src/client/graph-pond/preference.ts'

vi.mock('../src/client/graph-pond/surface.ts', () => ({ loadScene: vi.fn() }))

function drawing(kind: 'webgl2' | '2d' = '2d') {
  return { kind, layers: [document.createElement('canvas')], dispose: vi.fn(), frame: vi.fn(), input: vi.fn() }
}

class Preference extends EventTarget {
  matches = false
  set(value: boolean) {
    this.matches = value
    this.dispatchEvent(new Event('change'))
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  document.body.removeAttribute('data-pcs-accent')
  document.body.replaceChildren()
})

function surface() {
  const reduced = new Preference()
  const forced = new Preference()
  const canvas = document.createElement('span')
  const graph = document.createElement('div')
  graph.append(canvas)
  document.body.append(graph)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const visibility = (value: boolean) => {
    hidden.mockReturnValue(!value)
    document.dispatchEvent(new Event('visibilitychange'))
  }
  const disconnect = vi.fn()
  let resize: (width: number, height: number) => void
  let intersect: (visible: boolean) => void
  vi.stubGlobal('ResizeObserver', class {
    disconnect = disconnect
    constructor(update: (entries: { contentRect: { width: number; height: number } }[]) => void) {
      resize = (width, height) => { update([{ contentRect: { width, height } }]) }
    }
    observe() { resize(900, 600) }
  })
  vi.stubGlobal('IntersectionObserver', class {
    disconnect = disconnect
    constructor(update: (entries: { isIntersecting: boolean }[]) => void) {
      intersect = (isIntersecting) => { update([{ isIntersecting }]) }
    }
    observe() { intersect(false) }
  })
  const idle = new Map<number, () => void>()
  const queue = new Map<number, FrameRequestCallback>()
  let next = 1
  const schedule = vi.fn((paint: FrameRequestCallback) => { queue.set(++next, paint); return next })
  vi.stubGlobal('matchMedia', (query: string) => query.includes('reduced-motion') ? reduced : forced)
  vi.stubGlobal('requestAnimationFrame', schedule)
  vi.stubGlobal('cancelAnimationFrame', (id: number) => queue.delete(id))
  vi.stubGlobal('requestIdleCallback', (task: () => void) => { idle.set(++next, task); return next })
  vi.stubGlobal('cancelIdleCallback', (id: number) => idle.delete(id))
  vi.stubGlobal('devicePixelRatio', 3)
  const status = vi.fn()
  const owner = attachGraphPond(canvas, 'test-pond', status)!
  const configure = (active: boolean) => { owner.update(active, defaultAppearance) }
  const runIdle = () => {
    expect(idle.size).toBe(1)
    const entries = [...idle.values()]
    idle.clear()
    for (const task of entries) task()
  }
  const ready = async () => {
    runIdle()
    await vi.dynamicImportSettled()
  }
  const frame = (time: number) => {
    expect(queue.size).toBe(1)
    const entries = [...queue.values()]
    queue.clear()
    for (const paint of entries) paint(time)
  }
  return { owner, configure, status, runIdle, canvas, resize: resize!, intersect: intersect!, idle, queue, schedule, forced, reduced,
    ready, frame, visibility, disconnect }
}

it('defers scene loading, coalesces sizes and stops the only loop for every hidden surface', async () => {
  const scene = drawing()
  vi.mocked(loadScene).mockResolvedValueOnce(scene)
  const view = surface()
  view.configure(true)
  expect(view.idle.size).toBe(0)
  view.intersect(true)
  view.visibility(false)
  expect(view.idle.size).toBe(0)
  expect(loadScene).not.toHaveBeenCalled()
  view.visibility(true)
  await view.ready()
  expect(loadScene).toHaveBeenCalledTimes(1)
  view.resize(1000, 420)
  view.resize(1100, 440)
  view.frame(1000)
  expect(scene.frame).toHaveBeenCalledWith(defaultAppearance, 1100, 440, 0, false)
  expect(view.canvas.hasAttribute('data-pond-ready')).toBe(true)
  view.frame(1016)
  expect(scene.frame).toHaveBeenCalledTimes(1)
  view.frame(1034)
  expect(scene.frame).toHaveBeenCalledTimes(2)
  for (const set of [view.configure, view.intersect, view.visibility, (active: boolean) => { view.forced.set(!active) }]) {
    set(false)
    expect(view.queue.size).toBe(0)
    set(true)
    expect(view.queue.size).toBe(1)
  }
  view.frame(60_000)
  expect(scene.frame).toHaveBeenLastCalledWith(defaultAppearance, 1100, 440, 0, false)
  expect(loadScene).toHaveBeenCalledTimes(1)
  view.owner.dispose()
  expect(scene.dispose).toHaveBeenCalledTimes(1)
  expect(view.disconnect).toHaveBeenCalledTimes(2)
  view.visibility(true)
  expect(view.queue.size).toBe(0)
})

it('renders one static frame on resize or style changes and releases all artwork at full transparency', async () => {
  const scene = drawing()
  vi.mocked(loadScene).mockResolvedValueOnce(scene)
  const view = surface()
  view.reduced.set(true)
  view.configure(true)
  view.intersect(true)
  await view.ready()
  expect(scene.frame).toHaveBeenCalledTimes(1)
  view.resize(860, 430)
  view.resize(900, 600)
  view.owner.update(true, { ...defaultAppearance, style: 'pixel' })
  expect(scene.frame).toHaveBeenCalledTimes(4)
  expect(view.schedule).not.toHaveBeenCalled()
  view.reduced.set(false)
  view.frame(500)
  view.reduced.set(true)
  expect(view.queue.size).toBe(0)
  view.owner.update(true, { ...defaultAppearance, transparency: 100 })
  expect(view.canvas.childElementCount).toBe(0)
  expect(scene.dispose).toHaveBeenCalledTimes(1)
  expect(view.idle.size).toBe(0)
  view.owner.dispose()
  expect(view.canvas.hasAttribute('data-pond-ready')).toBe(false)
})

it('supersedes a pending season and rejects a late decode after teardown', async () => {
  const pending = surface()
  pending.configure(true)
  pending.intersect(true)
  pending.owner.dispose()
  expect(pending.idle.size).toBe(0)
  const first = drawing()
  const work = Promise.withResolvers<Awaited<ReturnType<typeof loadScene>>>()
  const second = drawing()
  vi.mocked(loadScene).mockReturnValueOnce(work.promise).mockResolvedValueOnce(second)
  const opened = surface()
  opened.configure(true)
  opened.intersect(true)
  opened.runIdle()
  await vi.waitFor(() => { expect(loadScene).toHaveBeenCalledTimes(1) })
  opened.owner.update(true, { ...defaultAppearance, season: 'winter' })
  expect(vi.mocked(loadScene).mock.calls[0]![2].aborted).toBe(true)
  await opened.ready()
  opened.frame(30)
  expect(opened.canvas.firstChild).toBe(second.layers[0])
  opened.owner.dispose()
  work.resolve(first)
  await Promise.resolve()
  expect(first.dispose).toHaveBeenCalledTimes(1)
  expect(second.dispose).toHaveBeenCalledTimes(1)
  expect(first.frame).not.toHaveBeenCalled()
  expect(opened.canvas.childElementCount).toBe(0)
  expect(opened.queue.size).toBe(0)
})

it('recovers once from GPU loss without replaying food and stops after a second loss', async () => {
  const gpu = drawing('webgl2')
  const cpu = drawing()
  vi.mocked(loadScene).mockResolvedValueOnce(gpu).mockResolvedValueOnce(cpu)
  const view = surface()
  view.configure(true)
  view.intersect(true)
  await view.ready()
  view.frame(30)
  view.owner.tapCenter()
  expect(gpu.input).toHaveBeenCalledWith('tap', 450, 300)
  vi.mocked(loadScene).mock.calls[0]![4]()
  expect(gpu.dispose).toHaveBeenCalledOnce()
  await view.ready()
  expect(vi.mocked(loadScene).mock.calls[1]![3]).toBe(true)
  view.frame(60)
  expect(cpu.input).not.toHaveBeenCalled()
  vi.mocked(loadScene).mock.calls[1]![4]()
  expect(view.queue.size).toBe(0)
  expect(view.idle.size).toBe(0)
  expect(cpu.dispose).toHaveBeenCalledOnce()
  expect(view.status).toHaveBeenLastCalledWith('unavailable')
  view.owner.dispose()
})

it.each(['decode', 'paint'])('drops a failed %s without leaving work on the graph', async (failure) => {
  const scene = drawing()
  if (failure === 'decode') vi.mocked(loadScene).mockRejectedValueOnce(new Error('Missing artwork'))
  else {
    scene.frame.mockImplementationOnce(() => { throw new Error('No surface') })
    vi.mocked(loadScene).mockResolvedValueOnce(scene)
  }
  const view = surface()
  view.configure(true)
  view.intersect(true)
  await view.ready()
  if (failure === 'paint') view.frame(50)
  expect(view.queue.size).toBe(0)
  expect(view.canvas.hasAttribute('data-pond-ready')).toBe(false)
  expect(view.canvas.parentElement?.isConnected).toBe(true)
  expect(view.status).toHaveBeenLastCalledWith('unavailable')
  view.owner.dispose()
})
