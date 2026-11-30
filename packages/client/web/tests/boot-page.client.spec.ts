// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BootPage } from '../src/boot-page.ts'

afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals() })

function mount() {
  const el = document.createElement('div')
  document.body.append(el)
  return { el, page: new BootPage(el) }
}

describe('BootPage', () => {
  it('reveals the PCS wordmark and slogan once after late carrier injections', () => {
    const { el, page } = mount()
    vi.stubGlobal('__PANOPTIC_PROJECT_HOME__', true)
    page.showPcsBrand()
    const wordmark = el.querySelector('[data-pcs-boot-wordmark]')
    expect(wordmark?.getAttribute('aria-label')).toBe('Panoptic Super')
    expect(Array.from(wordmark?.children ?? [], unit => unit.textContent)).toEqual(['Panoptic', 'Super'])
    const slogan = el.querySelector('[data-pcs-boot-slogan]')
    expect(slogan?.textContent).toBe('遍观万有，推演万象')
    const firstWord = wordmark?.firstElementChild
    page.showPcsBrand()
    page.fail('Test boot failure')
    expect(wordmark?.firstElementChild).toBe(firstWord)
    expect(el.querySelectorAll('[data-pcs-boot-slogan]')).toHaveLength(1)
    expect(el.querySelector('[data-pcs-boot-slogan]')).toBe(slogan)
    expect(el.textContent).toContain('Test boot failure')
  })

  it('draws the loading skeleton before any plugin state arrives', () => {
    const { el } = mount()
    expect(el.firstElementChild?.getAttribute('data-dsh-boot')).toBe('')
    expect(el.textContent).toContain('HARNESS')
    expect(el.textContent).toContain('Loading plugins…')
  })

  it('waits for the PCS slogan when the client and wordmark are ready first', async () => {
    vi.stubGlobal('__PANOPTIC_PROJECT_HOME__', true)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const { el, page } = mount()
    const brand = el.querySelector('[data-pcs-boot-slogan]')!.parentElement!
    let complete!: () => void
    const finished = new Promise<void>((resolve) => { complete = resolve })
    const getAnimations = vi.fn(() => [{ playState: 'finished' }, { playState: 'running', finished }])
    Object.defineProperty(brand, 'getAnimations', { value: getAnimations })
    const entered = vi.fn()
    const handoff = page.finishReveal().then(entered)
    await Promise.resolve()
    expect(getAnimations).toHaveBeenCalledWith({ subtree: true })
    expect(entered).not.toHaveBeenCalled()
    complete()
    await handoff
    expect(entered).toHaveBeenCalledOnce()
  })

  it('lets reduced-motion or already-completed reveals hand off immediately', async () => {
    vi.stubGlobal('__PANOPTIC_PROJECT_HOME__', true)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const { el, page } = mount()
    const brand = el.querySelector('[data-pcs-boot-slogan]')!.parentElement!
    Object.defineProperty(brand, 'getAnimations', { value: () => [{ playState: 'finished' }] })
    await page.finishReveal()
  })

  it('releases a pending reveal when the boot page is disposed', async () => {
    vi.stubGlobal('__PANOPTIC_PROJECT_HOME__', true)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const { el, page } = mount()
    const brand = el.querySelector('[data-pcs-boot-slogan]')!.parentElement!
    const finished = new Promise<void>(() => {})
    Object.defineProperty(brand, 'getAnimations', { value: () => [{ playState: 'running', finished }] })
    const handoff = page.finishReveal()
    page.dispose()
    await handoff
    expect(el.childNodes).toHaveLength(0)
  })

  it('keeps loading while entries are active or loading', () => {
    const { el, page } = mount()
    page.setTotal(2)
    const spinner = el.querySelector<HTMLElement>('[data-dsh-boot-spinner]')
    expect(spinner?.style.getPropertyValue('--dsh-boot-arc')).toBe('72deg')
    page.setState('a', 'active')
    expect(spinner?.style.getPropertyValue('--dsh-boot-arc')).toBe('180deg')
    page.setState('b', 'loading')
    expect(el.querySelector('[data-dsh-boot-spinner]')).toBe(spinner)
    page.setState('b', 'active')
    expect(spinner?.style.getPropertyValue('--dsh-boot-arc')).toBe('288deg')
    expect(el.textContent).toContain('Loading plugins…')
    expect(el.textContent).not.toContain('Failed to load plugins')
  })

  it('lists failed entries', () => {
    const { el, page } = mount()
    page.setState('@deepseek-ai/dsh-client-ui-layout', 'failed')
    page.setState('ok', 'active')
    page.setState('@deepseek-ai/dsh-client-ui-tool', 'failed')
    expect(el.textContent).toContain('@deepseek-ai/dsh-client-ui-layout')
    expect(el.textContent).toContain('@deepseek-ai/dsh-client-ui-tool')
    expect(el.textContent).not.toContain('ok')
    expect(el.textContent).not.toContain('Loading plugins…')
  })

  it('shows the complete sweep report', () => {
    const { el, page } = mount()
    const report = 'web boot: 1 entry did not activate\nx: pending (waiting for service: y)'
    page.fail(report)
    page.setState('a', 'active')
    expect(el.textContent).toContain(report)
    expect(el.textContent).not.toContain('Loading plugins…')
  })

  it('detaches on disposal', () => {
    const { el, page } = mount()
    page.dispose()
    expect(el.childNodes).toHaveLength(0)
  })
})
