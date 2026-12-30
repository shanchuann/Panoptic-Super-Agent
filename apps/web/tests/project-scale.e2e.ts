/** Exercise a cold and warm workspace, dense graph, and read-only task history in the built Web client. */
import { mkdir, writeFile } from 'node:fs/promises'
import { arch, cpus, platform, release, totalmem } from 'node:os'
import { join } from 'node:path'
import { chromium, type Locator, type Page } from 'playwright'
import { expect, it, onTestFinished, vi } from 'vitest'
import { observeProjectView } from './release-view-evidence.ts'
import { launchWebScaffold } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

const finalTask = 'Confirm the release window'
const taskCount = 199
const view = { width: 1440, height: 900 }

function markStartup() {
  document.addEventListener('animationend', (event) => {
    if (event.target instanceof Element && event.target.matches('[data-pcs-boot-slogan]')) {
      performance.mark('brand-painted')
    }
  })
  const first = (name: string, selector: string) => {
    const poll = () => {
      if (document.querySelector(selector)) performance.mark(name)
      else if (performance.now() < 10_000) requestAnimationFrame(poll)
    }
    requestAnimationFrame(poll)
  }
  first('graph-mount', '[data-graph-node="project"]')
  first('composer-mount', '[data-composer-input][contenteditable="true"]')
  first('nav-mount', '[data-project-sidebar]')
  if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
    new PerformanceObserver((records) => {
      for (const entry of records.getEntries()) {
        performance.measure('startup-task', { start: entry.startTime, duration: entry.duration })
      }
    }).observe({ type: 'longtask' })
  }
}

function startupPhases() {
  const navigation = performance.getEntriesByType('navigation')[0]
  const resources = performance.getEntriesByType('resource')
    .filter((entry): entry is PerformanceResourceTiming => entry instanceof PerformanceResourceTiming)
  const tasks = performance.getEntriesByName('startup-task', 'measure')
  const mark = (name: string) => performance.getEntriesByName(name).at(0)?.startTime
  const latest = (group: string) => Math.max(0, ...resources.filter(entry => entry.initiatorType === group).map(entry => entry.responseEnd))
  return {
    firstByte: navigation instanceof PerformanceNavigationTiming ? navigation.responseStart : null,
    dom: navigation instanceof PerformanceNavigationTiming ? navigation.domContentLoadedEventEnd : null,
    paint: mark('first-contentful-paint'), reveal: mark('brand-painted'),
    sidebar: mark('nav-mount'), hub: mark('graph-mount'), composer: mark('composer-mount'),
    resources: resources.length, transfer: resources.reduce((sum, item) => sum + item.transferSize, 0),
    scriptEnd: latest('script'), fetchEnd: latest('fetch'),
    stalled: tasks.reduce((sum, item) => sum + item.duration, 0), longest: Math.max(0, ...tasks.map(item => item.duration)),
    largeResources: resources.toSorted((a, b) => b.decodedBodySize - a.decodedBodySize).slice(0, 5).map(item => ({
      type: item.initiatorType, decoded: item.decodedBodySize, start: item.startTime, end: item.responseEnd,
    })),
  }
}

async function openFromShelf(page: Page, title: string) {
  const nav = page.getByRole('navigation', { name: 'Global panels', exact: true })
  await nav.hover()
  await nav.getByRole('button', { name: 'Workspaces', exact: true }).click()
  const shelf = page.getByRole('main', { name: 'Workspaces', exact: true })
  const book = shelf.getByRole('button', { name: title, exact: true })
  if (await book.getAttribute('aria-pressed') !== 'true') await book.click()
  return shelf.getByRole('button', { name: 'Open workspace', exact: true })
}

async function measureInput(target: Locator, name: 'graph' | 'feedback') {
  await target.evaluate((button, key) => {
    button.addEventListener('pointerdown', (event) => {
      performance.mark(key, { startTime: event.timeStamp })
    }, { once: true, capture: true })
  }, name)
  await target.click()
}

async function elapsed(page: Page, endpoint: 'startup' | 'graph' | 'feedback') {
  return await page.evaluate(async ({ endpoint, taskCount, finalTask }) => {
    const start = endpoint === 'startup' ? 0 : performance.getEntriesByName(endpoint, 'mark').at(-1)?.startTime
    if (start === undefined) throw new Error('No actual input for ' + endpoint)
    const hit = (target: Element | null) => {
      if (!target || target.closest('[inert], [aria-disabled="true"], [disabled]')) return false
      const box = (target.querySelector('circle') ?? target).getBoundingClientRect()
      const point = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
      return box.width > 0 && box.height > 0 && target.contains(point)
    }
    const ready = () => {
      if (endpoint === 'startup') {
        return hit(document.querySelector('[data-graph-node="project"]'))
          && hit(document.querySelector('[data-composer-input][contenteditable="true"]'))
      }
      if (endpoint === 'graph') {
        const target = document.querySelector('[data-graph-id="task:' + String(taskCount - 1) + '"]')
        return document.querySelectorAll('[data-graph-node]').length === taskCount + 1
          && target?.getAttribute('aria-label')?.includes(finalTask) === true && hit(target)
      }
      const title = document.querySelector('[data-pcs-header-leading] strong')
      const pane = document.querySelector('[data-graph-results][data-open]')
      const history = pane?.querySelector('[data-project-history]')
      if (!pane || !history || !hit(history)) return false
      const criteria = pane.querySelector('[data-project-task-criteria] p')
      if (criteria?.textContent !== 'Confirm a date with the owner' || !hit(criteria)) return false
      const style = getComputedStyle(pane)
      return title?.textContent?.trim() === finalTask && hit(title)
        && style.visibility === 'visible' && style.opacity === '1' && style.transform === 'none'
    }
    let frames = 0
    do {
      await new Promise<void>(resolve => requestAnimationFrame(() => { resolve() }))
      frames = ready() ? frames + 1 : 0
      if (performance.now() - start > 10_000) throw new Error('Could not interact with ' + endpoint)
    } while (frames < 2)
    const ms = performance.now() - start
    if (!Number.isFinite(ms) || ms <= 0) throw new Error('Missing browser time')
    return ms
  }, { endpoint, taskCount, finalTask })
}

async function inspectTargets(graph: Locator) {
  return await graph.locator('[data-graph-node="task"]').evaluateAll((tasks) => {
    let visible = 0
    let missed = 0
    let overlap = 0
    const boxes: DOMRect[] = []
    for (const node of tasks) {
      const rect = (node.querySelector('circle') ?? node).getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) continue
      const x = rect.x + rect.width / 2
      const y = rect.y + rect.height / 2
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue
      const clip = node.closest('[data-project-branches], [data-project-rows]')?.getBoundingClientRect()
      if (clip && (x < clip.left || x >= clip.right || y < clip.top || y >= clip.bottom)) continue
      visible++
      if (!node.contains(document.elementFromPoint(x, y))) missed++
      const label = (node.querySelector('text') ?? node).getBoundingClientRect()
      if (boxes.some(box => box.right > label.left && box.left < label.right && box.top < label.bottom && box.bottom > label.top)) overlap++
      boxes.push(label)
    }
    return { total: tasks.length, visible, missed, overlap }
  })
}

it('measures the complete brand sequence and immediate reduced-motion handoff on the same workspace', async () => {
  const host = await launchWebScaffold({ panoptic: true })
  onTestFinished(() => host.close())
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Documentation')
  await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    const page = await browser.newPage({ viewport: view, reducedMotion, locale: 'en-US' })
    await page.addInitScript(markStartup)
    await page.goto(host.authenticatedUrl, { waitUntil: 'commit' })
    const startup = await elapsed(page, 'startup')
    const phases = await page.evaluate(startupPhases)
    console.info('Startup phases', JSON.stringify({ reducedMotion, startup, phases }))
    if (reducedMotion === 'reduce') expect(phases.reveal).toBeUndefined()
    else {
      expect(phases.reveal).toBeGreaterThan(0)
      expect(phases.reveal).toBeLessThanOrEqual(phases.sidebar!)
    }
    await page.close()
  }
}, 90_000)

it('opens a 200-node project from a new and returning workspace and inspects the last task', async () => {
  const started = performance.now()
  const initialRss = process.memoryUsage.rss()
  const host = await launchWebScaffold({ panoptic: true })
  onTestFinished(() => host.close())
  const hostMs = performance.now() - started
  const entries = []
  for (const title of ['Release notes', 'Documentation']) {
    const path = join(host.workspaceCwd, title)
    await mkdir(path)
    const { id } = await host.ctx.workspaceRegistry.create(path, title)
    const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
    entries.push({ id, sessionId, title })
  }
  const launch = performance.now()
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, view.height)
  await page.setViewportSize(view)
  await page.addInitScript(markStartup)
  page.setDefaultTimeout(12_000)
  const browserMs = performance.now() - launch
  const events: string[] = []
  page.on('pageerror', () => { events.push('uncaught') })
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type())) events.push(message.type()) })
  page.on('response', (response) => {
    if (response.status() >= 400) events.push('HTTP ' + String(response.status()))
  })
  const proof = process.env.PCS_REL_EVIDENCE_PATH
  const dir = proof === undefined ? undefined : join(proof, 'scale')
  if (dir !== undefined) await mkdir(dir, { recursive: true })
  const graph = page.getByRole('main', { name: 'Graph', exact: true })
  const reader = vi.spyOn(host.ctx.workspaceController, 'projectGraph')
  onTestFinished(() => { reader.mockRestore() })
  const samples = []
  const environment = {
    os: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model.trim(), threads: cpus().length,
    ramBytes: totalmem(), node: process.version, chromium: browser.version(), view, initialRss, hostMs, browserMs,
  }
  await page.goto(host.authenticatedUrl, { waitUntil: 'commit' })
  const firstStartup = await elapsed(page, 'startup')
  const firstPhases = await page.evaluate(startupPhases)
  const initial = await graph.locator('[data-graph-node="project"]').getAttribute('aria-label')
  const small = entries.find(item => initial === 'Workspace · ' + item.title)
  const large = entries.find(item => item !== small)
  if (!small || !large) throw new Error('Expected two separate workspaces')
  const projects = host.ctx.workspaceRegistry.projects
  const command = { actor: 'scale-fixture', commandId: 'scale-plan', correlationId: large.sessionId }
  const seed = performance.now()
  await projects.plan(large.id, { goal: 'Check the documentation before release', constraints: [], steps: [
    { title: 'Review the release summary', acceptance: 'Match the release identifier with the approved version' },
    { title: 'Prepare a change list', acceptance: 'Include the affected packages and configuration changes' },
  ] }, 10, command)
  const first = projects.listTasks(large.id)[0]
  if (!first) throw new Error('Missing project task')
  for (let index = 2; index < taskCount; index++) {
    const last = index === taskCount - 1
    const item = await projects.createTask(large.id, {
      goalId: first.goalId,
      title: last ? finalTask : ['Check references', 'Compare translations', 'Inspect sample output'][index % 3]! + ' ' + String(index),
      acceptance: [last ? 'Confirm a date with the owner' : 'Record the result for document ' + String(index)],
    }, { ...command, commandId: 'scale-' + String(index) })
    if (last) await projects.transitionTask(large.id, item.id, { to: 'blocked', missing: ['Release date'] }, command)
  }
  const seedMs = performance.now() - seed
  expect(projects.listTasks(large.id)).toHaveLength(taskCount)
  for (const phase of ['cold', 'warm'] as const) {
    if (phase === 'warm') await page.reload({ waitUntil: 'commit' })
    const startup = phase === 'cold' ? firstStartup : await elapsed(page, 'startup')
    const stages = phase === 'cold' ? firstPhases : await page.evaluate(startupPhases)
    await graph.getByRole('button', { name: 'Workspace · ' + small.title, exact: true }).waitFor()
    const launcher = await openFromShelf(page, large.title)
    const reads = () => reader.mock.calls.filter(([id]) => id === large.id).length
    const before = reads()
    if (phase === 'cold') expect(before).toBe(0)
    await measureInput(launcher, 'graph')
    const graphMs = await elapsed(page, 'graph')
    expect(reads()).toBeGreaterThan(before)
    const targets = await inspectTargets(graph)
    const target = graph.locator('[data-graph-id="task:198"]')
    expect(await target.getAttribute('aria-label')).toBe('Task · ' + finalTask + ' · Blocked')
    if (dir !== undefined) await page.screenshot({ path: join(dir, phase + '.png') })
    await measureInput(target, 'feedback')
    const feedback = await elapsed(page, 'feedback')
    if (dir !== undefined) await page.screenshot({ path: join(dir, phase + '-history.png') })
    const metrics = await page.evaluate(() => {
      const memory = 'memory' in performance ? performance.memory : undefined
      return typeof memory === 'object' && memory !== null && 'usedJSHeapSize' in memory
        && typeof memory.usedJSHeapSize === 'number' ? memory.usedJSHeapSize : null
    })
    samples.push({
      phase, startup, stages, graph: graphMs, feedback, targets, browserHeapBytes: metrics,
      hostRssBytes: process.memoryUsage.rss(), hostPeakRssKiB: process.resourceUsage().maxRSS,
    })
    if (dir !== undefined) await writeFile(join(dir, phase + '.json'),
      JSON.stringify({ environment, seedMs, sample: samples.at(-1), events }, null, 2) + '\n', { flag: 'wx' })
    await page.getByRole('button', { name: 'Back to graph', exact: true }).click()
    await expect.poll(() => target.evaluate(element => document.activeElement === element)).toBe(true)
    if (phase === 'cold') {
      const restore = await openFromShelf(page, small.title)
      await restore.click()
      await graph.getByRole('button', { name: 'Workspace · ' + small.title, exact: true }).waitFor()
    }
  }
  console.info('Project scale samples', JSON.stringify({ environment, seedMs, samples, events }))
  expect(events).toEqual([])
  for (const sample of samples) {
    expect(sample.targets).toMatchObject({ total: taskCount, missed: 0, overlap: 0 })
    expect(sample.targets.visible).toBe(2)
  }
}, 150_000)

it.each(['zh-CN', 'en-US'] as const)('opens every collapsed task and returns to it across layouts in %s', async (locale) => {
  const host = await launchWebScaffold({ panoptic: true })
  onTestFinished(() => host.close())
  const zh = locale === 'zh-CN'
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd, zh ? '交付检查' : 'Delivery checks')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  const projects = host.ctx.workspaceRegistry.projects
  const command = { actor: 'scale-reader', commandId: 'draft', correlationId: sessionId }
  const longTitle = zh ? '核对长标题在折叠组内的换行与焦点位置' : 'Review every reference, decision and outstanding verification step before handoff'
  await projects.plan(id, { goal: zh ? '核对本次交付的操作记录' : 'Inspect the activity log before handoff', constraints: [], steps: [
    { title: zh ? '检查记录' : 'Inspect records', acceptance: 'Review the activity log' },
    { title: longTitle, acceptance: 'Check every reference' },
  ] }, 10, command)
  const first = projects.listTasks(id)[0]
  if (!first) throw new Error('Missing task')
  for (let i = 2; i < 45; i++) {
    const task = await projects.createTask(id, {
      goalId: first.goalId, title: (zh ? '重看资料 ' : 'Read document ') + String(i),
      acceptance: ['Inspect sample ' + String(i)],
    }, { ...command, commandId: 'item-' + String(i) })
    if (i === 44) await projects.transitionTask(id, task.id, { to: 'blocked', missing: ['Confirmation'] }, command)
  }
  const before = projects.readProject(id)
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ viewport: view, locale, reducedMotion: 'reduce' })
  const { capture, finish } = observeProjectView(page, zh ? 'scale-zh' : 'scale-en')
  page.setDefaultTimeout(10_000)
  await page.goto(host.authenticatedUrl)
  const tree = page.locator('[data-project-branches]')
  const group = tree.locator('details').filter({ hasText: longTitle })
  const summary = group.locator('summary')
  await summary.waitFor()
  expect(await tree.locator('[data-graph-node="task"]').count()).toBe(45)
  await tree.getByRole('progressbar', { name: zh ? '已完成 0/45' : '0/45 done' }).waitFor()
  const blocked = tree.getByRole('button', { name: zh ? /重看资料 44.*已阻塞/u : /Read document 44.*Blocked/u })
  await blocked.waitFor()
  await summary.press('Enter')
  await group.getByRole('button', { name: new RegExp(longTitle, 'u') }).waitFor()
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await expect.poll(() => page.locator('body').evaluate(el => el.hasAttribute('data-ds-dark-theme'))).toBe(colorScheme === 'dark')
    for (const [width, zoom] of [[1440, 1], [1024, 1], [390, 1], [780, 2]] as const) {
      await page.setViewportSize({ width, height: 960 })
      await page.evaluate((value) => { document.documentElement.style.zoom = String(value) }, zoom)
      await summary.focus()
      await page.keyboard.press('Tab')
      const task = group.locator('button').first()
      await expect.poll(() => task.evaluate(el => el === document.activeElement)).toBe(true)
      await task.scrollIntoViewIfNeeded()
      await expect.poll(() => tree.evaluate((el) => {
        const focused = document.activeElement
        if (!focused || !el.contains(focused)) return false
        const box = focused.getBoundingClientRect()
        const frame = el.getBoundingClientRect()
        const style = getComputedStyle(focused)
        const outline = parseFloat(style.outlineWidth)
        const inset = Math.max(0, outline + parseFloat(style.outlineOffset)) * frame.width / el.clientWidth
        return outline > 0 && box.top - inset >= frame.top - 1 && box.bottom + inset <= frame.bottom + 1
          && box.left - inset >= frame.left - 1 && box.right + inset <= frame.right + 1
          && el.scrollWidth <= el.clientWidth + 1 && focused.scrollWidth <= focused.clientWidth + 1
          && box.width > 0 && box.height >= 40 && box.left >= -1 && box.right <= innerWidth + 1
          && focused.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      })).toBe(true)
      await capture(colorScheme + '-' + String(width) + '-' + String(zoom), task)
      await task.press('Enter')
      await page.locator('[data-project-history]').waitFor()
      const criteria = page.getByRole('region', { name: zh ? '验收判据' : 'Acceptance criteria', exact: true })
      await criteria.getByText('Check every reference', { exact: true }).waitFor()
      await expect.poll(() => criteria.evaluate((node) => {
        const box = node.getBoundingClientRect()
        return node.scrollWidth <= node.clientWidth + 1 && box.width > 0 && box.height > 0
          && node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      })).toBe(true)
      await page.getByRole('button', { name: zh ? '返回图谱' : 'Back to graph', exact: true }).press('Enter')
      await expect.poll(() => task.evaluate(el => document.activeElement === el && !!el.closest('details[open]'))).toBe(true)
    }
  }
  await page.evaluate(() => { document.documentElement.style.zoom = '' })
  await page.setViewportSize(view)
  const count = await group.locator('button').count()
  expect(count).toBeGreaterThan(40)
  for (const button of await group.locator('button').all()) {
    await button.scrollIntoViewIfNeeded()
    expect(await button.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
    })).toBe(true)
  }
  await summary.press('Space')
  await expect.poll(() => group.evaluate(el => el.hasAttribute('open'))).toBe(false)
  expect(projects.readProject(id)).toEqual(before)
  finish()
}, 120_000)

it('keeps all forty nodes individually readable and reachable before aggregation', async () => {
  const host = await launchWebScaffold({ panoptic: true })
  onTestFinished(() => host.close())
  const { id } = await host.ctx.workspaceRegistry.create(host.workspaceCwd, 'Verification')
  const { sessionId } = await host.ctx.sessionController.create({ workspaceId: id, projectConversation: true })
  const projects = host.ctx.workspaceRegistry.projects
  const command = { actor: 'medium-reader', commandId: 'seed', correlationId: sessionId }
  await projects.plan(id, { goal: 'Verify handoff', constraints: [], steps: [
    { title: 'Record source material', acceptance: 'Check filenames' },
    { title: 'Review the draft', acceptance: 'Confirm agreement' },
  ] }, 10, command)
  const first = projects.listTasks(id)[0]
  if (!first) throw new Error('Missing task')
  for (let i = 2; i < 39; i++) {
    await projects.createTask(id, {
      goalId: first.goalId, title: 'Verify document ' + String(i),
      acceptance: ['Compare the two recorded sources'],
    }, { ...command, commandId: 'medium-' + String(i) })
  }
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ viewport: view, locale: 'en-US', reducedMotion: 'reduce' })
  page.setDefaultTimeout(10_000)
  const { capture, finish } = observeProjectView(page, 'medium')
  await page.goto(host.authenticatedUrl)
  const graph = page.getByRole('main', { name: 'Graph', exact: true })
  const last = graph.getByRole('button', { name: 'Task · Verify document 38 · Backlog', exact: true })
  await last.waitFor()
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    await expect.poll(() => graph.getByRole('button', { name: /^Task ·/u }).count()).toBe(39)
    const firstNode = graph.getByRole('button', { name: /^Task · Record source material/u })
    await firstNode.scrollIntoViewIfNeeded()
    await capture('all-' + String(width), firstNode)
    const layout = await inspectTargets(graph)
    expect(layout).toMatchObject({ total: 39, missed: 0, overlap: 0 })
    expect(layout.visible).toBeGreaterThan(1)
    const scroller = graph.locator('[data-project-rows]')
    expect(await scroller.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    expect(await graph.locator('details').count()).toBe(0)
    for (const node of await graph.getByRole('button', { name: /^Task ·/u }).all()) {
      await node.scrollIntoViewIfNeeded()
      expect(await node.evaluate((el) => {
        const target = el.querySelector('circle') ?? el
        const box = target.getBoundingClientRect()
        return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      })).toBe(true)
    }
    const previous = graph.getByRole('button', { name: /^Task · Verify document 37 ·/u })
    await previous.focus()
    await page.keyboard.press('Tab')
    await expect.poll(() => last.evaluate(el => el === document.activeElement)).toBe(true)
    await graph.getByRole('tooltip').getByText('Verify document 38', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await graph.getByRole('tooltip').waitFor({ state: 'hidden' })
    await last.press('Enter')
    await page.locator('[data-project-history]').waitFor()
    await page.getByRole('button', { name: 'Back to graph', exact: true }).press('Enter')
    await expect.poll(() => last.evaluate(el => document.activeElement === el)).toBe(true)
  }
  finish()
}, 90_000)
