/**
 * Framework-free boot page and failure report. It remains available when a
 * client plugin fails because React arrives only with the UI renderer.
 * @module @deepseek-ai/dsh-client-web/src/boot-page
 */
import type { LoaderEntryState } from './loader-status.ts'
import css from './boot-page.module.css'

/** Create a div with one module class and optional text. */
function div(className: string | undefined, text?: string): HTMLDivElement {
  const el = document.createElement('div')
  el.className = className ?? ''
  if (text !== undefined) el.textContent = text
  return el
}

/** Kernel-owned page mounted below the application's root element. */
export class BootPage {
  private readonly root: HTMLDivElement
  private readonly card: HTMLDivElement
  private readonly brand: HTMLDivElement
  private readonly wordmark: HTMLDivElement
  private readonly spinner: HTMLDivElement
  private readonly hint: HTMLDivElement
  private readonly states = new Map<string, LoaderEntryState>()
  private readonly active = new Set<string>()
  private total = 0
  private failure: string | undefined
  private releaseReveal: (() => void) | undefined

  /**
   * Build and attach the boot page.
   * @param container - Application mount point.
   */
  constructor(container: HTMLElement) {
    this.root = div(css.boot)
    this.root.dataset.dshBoot = ''
    this.card = div(css.card)
    this.brand = div(css.brand)
    this.wordmark = div(css.wordmark, 'HARNESS')
    this.spinner = div(css.spinner)
    this.spinner.dataset.dshBootSpinner = ''
    this.hint = div(css.hint, 'Loading plugins…')
    this.brand.append(this.wordmark)
    this.card.append(this.brand, this.spinner, this.hint)
    this.root.append(this.card)
    container.append(this.root)
    this.updateProgress()
    this.showPcsBrand()
  }

  /** Reveal the PCS wordmark and slogan once the carrier enables the PCS workspace. */
  showPcsBrand(): void {
    if ((globalThis as { __PANOPTIC_PROJECT_HOME__?: boolean }).__PANOPTIC_PROJECT_HOME__ !== true) return
    if (this.wordmark.hasAttribute('data-pcs-boot-wordmark')) return
    this.wordmark.dataset.pcsBootWordmark = ''
    this.wordmark.setAttribute('role', 'heading')
    this.wordmark.setAttribute('aria-level', '1')
    this.wordmark.setAttribute('aria-label', 'Panoptic Super')
    this.wordmark.replaceChildren(...['Panoptic', 'Super'].map((word) => {
      const unit = document.createElement('span')
      unit.textContent = word
      unit.setAttribute('aria-hidden', 'true')
      return unit
    }))
    const slogan = div(css.slogan, '遍观万有，推演万象')
    slogan.lang = 'zh-CN'
    slogan.dataset.pcsBootSlogan = ''
    this.brand.append(slogan)
  }

  /**
   * Let the in-progress PCS brand reveal finish before handing off the visible page.
   * @returns Resolves immediately when no reveal is running or the page is hidden.
   */
  async finishReveal(): Promise<void> {
    const document = this.root.ownerDocument
    const view = document.defaultView
    if (!this.wordmark.hasAttribute('data-pcs-boot-wordmark') || document.hidden || view === null) return
    const animations = (this.brand.getAnimations?.({ subtree: true }) ?? [])
      .filter(animation => animation.pending || animation.playState === 'running')
    if (animations.length === 0) return

    await new Promise<void>((resolve) => {
      let frame: number | undefined
      const done = (): void => {
        this.releaseReveal = undefined
        document.removeEventListener('visibilitychange', onVisibility)
        if (frame !== undefined) view.cancelAnimationFrame(frame)
        resolve()
      }
      const onVisibility = (): void => { if (document.hidden) done() }
      this.releaseReveal = done
      document.addEventListener('visibilitychange', onVisibility)
      void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
        if (this.releaseReveal !== done) return
        // Paint the completed reveal before the renderer replaces it.
        frame = view.requestAnimationFrame(() => {
          frame = view.requestAnimationFrame(done)
        })
      })
    })
  }

  /**
   * Set the number of loader entries represented by the progress arc.
   * @param total - Complete boot roster size.
   */
  setTotal(total: number): void {
    this.total = total
    this.updateProgress()
  }

  /**
   * Project one loader entry's fiber state.
   * @param id - Loader entry name.
   * @param state - Projected fiber state.
   */
  setState(id: string, state: LoaderEntryState): void {
    this.states.set(id, state)
    if (state === 'active') this.active.add(id)
    this.updateProgress()
    this.render()
  }

  /**
   * Display the boot failure report.
   * @param message - Failure report text.
   */
  fail(message: string): void {
    this.failure = message
    this.render()
  }

  /** Detach the page before or after the UI renderer takes the mount point. */
  dispose(): void {
    this.releaseReveal?.()
    this.root.remove()
  }

  /** Redraw the state-dependent content below the wordmark. */
  private render(): void {
    const failed = [...this.states].filter(([, state]) => state === 'failed').map(([id]) => id)
    if (this.failure === undefined && failed.length === 0) {
      if (this.spinner.parentElement !== this.card) {
        this.card.replaceChildren(this.brand, this.spinner, this.hint)
      }
      return
    }
    const report = div(css.failed)
    report.append(div(css.failedTitle, 'Failed to load plugins'))
    for (const id of failed) report.append(div(css.failedItem, id))
    if (this.failure !== undefined) report.append(div(css.failedItem, this.failure))
    this.card.replaceChildren(this.brand, report)
  }

  /** Grow the rotating arc monotonically as loader entries activate. */
  private updateProgress(): void {
    const ratio = this.total === 0 ? 0 : Math.min(this.active.size / this.total, 1)
    this.spinner.style.setProperty('--dsh-boot-arc', `${String(Math.round(72 + ratio * 216))}deg`)
  }
}
