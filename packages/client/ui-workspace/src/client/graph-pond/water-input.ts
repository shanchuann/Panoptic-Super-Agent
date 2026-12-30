/** Passive graph gestures. The graph remains the sole owner of pointer capture, dragging and zooming. */
import type { WaterGesture } from './simulation.ts'

function blank(target: EventTarget | null, stage: HTMLElement): boolean {
  return target === stage || (target instanceof SVGSVGElement && stage.contains(target))
}

/**
 * Observe only gestures beginning and ending on unoccupied water.
 * @param stage - Graph container or preview button.
 * @param layer - The exact visible pond rectangle.
 * @param enabled - Whether the current scene accepts gestures.
 * @param send - Local simulation input in CSS pixels.
 * @param signal - Cancels listeners on unmount.
 * @returns A function that discards interrupted gestures.
 */
export function observeWater(
  stage: HTMLElement, layer: HTMLElement, enabled: () => boolean,
  send: (kind: WaterGesture, x: number, y: number) => void, signal: AbortSignal,
): () => void {
  let press: { id: number; x: number; y: number; time: number; button: number } | undefined
  let wake: { x: number; y: number; time: number } | undefined
  const reset = () => { press = undefined; wake = undefined }
  const disturb = (event: PointerEvent, gesture: WaterGesture) => {
    const box = layer.getBoundingClientRect()
    send(gesture, event.clientX - box.left, event.clientY - box.top)
  }
  const options = { signal, passive: true }
  stage.addEventListener('pointerdown', (event) => {
    reset()
    if (!event.isPrimary || (event.button !== 0 && event.button !== 2) || !enabled() || !blank(event.target, stage)) return
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp, button: event.button }
  }, options)
  stage.addEventListener('pointermove', (event) => {
    if (press && (event.pointerId !== press.id || event.clientX !== press.x || event.clientY !== press.y)) press = undefined
    if (event.buttons !== 0 || !event.isPrimary || event.pointerType === 'touch' || !blank(event.target, stage) || !enabled()) return
    const { clientX: x, clientY: y, timeStamp: time } = event
    if (wake && (time - wake.time < 140 || Math.hypot(wake.x - x, wake.y - y) < 10)) return
    wake = { x, y, time }
    disturb(event, 'wake')
  }, options)
  stage.addEventListener('pointerup', (event) => {
    const start = press
    reset()
    if (!start || !event.isPrimary || start.id !== event.pointerId || event.button !== start.button ||
      start.x !== event.clientX || start.y !== event.clientY || !enabled()) return
    if (!blank(document.elementFromPoint(event.clientX, event.clientY), stage)) return
    disturb(event, event.button === 2 ? 'scare' : event.timeStamp - start.time >= 520 ? 'hold' : 'tap')
  }, options)
  for (const name of ['pointercancel', 'lostpointercapture', 'pointerleave', 'wheel', 'keydown', 'scroll']) {
    stage.addEventListener(name, reset, { ...options, capture: true })
  }
  return reset
}
