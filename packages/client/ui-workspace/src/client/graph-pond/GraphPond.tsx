/** Local pond presentation. The preview temporarily takes over animation from the graph. */
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/types'
import { attachGraphPond } from './renderer.ts'
import type { PondHandle, PondStatus } from './renderer.ts'
import { usePondAppearance } from './preference.ts'
import { usePondForecast } from './city-sync.ts'
import { usePondSchool } from './school.ts'
import css from './GraphPond.module.css'

let previews = 0
const listeners = new Set<() => void>()
function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}
const previewOpen = () => previews > 0

function useLayer(seed: string, active: boolean, onStatus?: (value: PondStatus) => void) {
  const { value: appearance } = usePondAppearance()
  const school = usePondSchool()
  const layer = useRef<HTMLSpanElement>(null)
  const handle = useRef<PondHandle | undefined>(undefined)
  useLayoutEffect(() => {
    if (!layer.current) return
    const instance = attachGraphPond(layer.current, seed, onStatus)
    handle.current = instance
    return () => {
      instance?.dispose()
      handle.current = undefined
    }
  }, [seed, onStatus])
  useLayoutEffect(() => {
    handle.current?.update(active, appearance, { revision: school.revision, fish: school.value.fish })
  }, [active, appearance, seed, onStatus, school.revision, school.value.fish])
  const content = <span ref={layer} className={css.pond} aria-hidden="true" data-graph-pond=""
    data-pond-style={appearance.style} data-pond-season={appearance.season}
    style={{ opacity: (100 - appearance.transparency) / 100, filter: `saturate(${appearance.saturation}%)` }} />
  return { content, handle }
}

/**
 * @param props - Stable workspace seed and owner-controlled visibility.
 * @returns A decorative surface that never receives graph input directly.
 */
export function GraphPond({ active, seed }: { active: boolean; seed: WorkspaceId }) {
  const preview = useSyncExternalStore(subscribe, previewOpen)
  usePondForecast(active)
  return useLayer(seed, active && !preview).content
}

/**
 * @param props - Name and availability feedback for the standalone settings section.
 * @returns An interactive, project-independent view with a keyboard tap at the center.
 */
export function PondPreview({ label, onStatus }: { label: string; onStatus: (value: PondStatus) => void }) {
  useLayoutEffect(() => {
    previews++
    for (const notify of listeners) notify()
    return () => {
      previews--
      for (const notify of listeners) notify()
    }
  }, [])
  const { content, handle } = useLayer('pond-preview', true, onStatus)
  return <button type="button" aria-label={label} className={css.preview} data-pond-preview=""
    onClick={(event) => { if (event.detail === 0) handle.current?.tapCenter() }}>{content}</button>
}
