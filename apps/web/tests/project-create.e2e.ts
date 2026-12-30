/** The first project message uses its primary conversation directly after directory selection. */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { launchWebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot, writeComposerDraft } from './support.ts'

const PROVIDER = 'project-create-fixture'
const MODEL = 'scripted'
const PROMPT = 'What is this project for?'
const REPLY = 'This is the first reply in the new project.'

class FirstReplyAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  readonly release = Promise.withResolvers<undefined>()

  override async listModels(provider: string) {
    return [{ provider, id: MODEL, name: MODEL }]
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    await this.release.promise
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: REPLY } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

it.each(['shelf', 'sidebar'] as const)('sends the first message from a project created through the %s without reloading', async (entry) => {
  const scaffold = await launchWebScaffold({ panoptic: true, firstUse: true })
  onTestFinished(() => scaffold.close())
  const adapter = new FirstReplyAdapter()
  scaffold.ctx.effect(() => scaffold.ctx.llm.registerAdapter([PROVIDER], adapter))
  await scaffold.ctx.agentDefaultModel.saveSelection({ provider: PROVIDER, model: MODEL })
  const directory = join(scaffold.workspaceCwd, 'first-project')
  await mkdir(directory)
  expect(await scaffold.ctx.workspaceRegistry.resolveByPath(directory)).toBeUndefined()

  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 900)
  page.setDefaultTimeout(15_000)
  const warnings: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'warning' || message.type() === 'error') warnings.push(message.text().split('\n')[0] ?? '')
  })
  page.on('pageerror', (error) => { warnings.push(error.message) })
  await page.goto(scaffold.authenticatedUrl)
  let navigations = 0
  page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) navigations++ })

  if (entry === 'shelf') {
    const navigation = page.getByRole('navigation', { name: 'Global panels', exact: true })
    await navigation.hover()
    await navigation.getByRole('button', { name: 'Workspaces', exact: true }).click()
    await page.getByRole('main', { name: 'Workspaces', exact: true }).waitFor()
  }
  const entrySurface = page.locator(entry === 'shelf' ? '[data-pcs-workspace-header]' : '[data-project-sidebar]')
  await entrySurface.getByRole('button', { name: 'New workspace', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Select Workspace Directory' })
  await picker.getByRole('button', { name: 'Edit path', exact: true }).click()
  const inputPath = picker.getByRole('textbox', { name: 'Edit path', exact: true })
  await inputPath.fill(directory)
  await inputPath.press('Enter')
  await picker.getByRole('button', { name: 'Open', exact: true }).click()

  const panel = page.locator('[data-project-home]')
  const input = panel.locator('[data-composer-input][contenteditable="true"]')
  const root = panel.getByRole('button', { name: 'Workspace · first-project', exact: true })
  try {
    await input.waitFor({ timeout: 5000 })
    expect(await input.getAttribute('data-placeholder')).toBe('Message or run a task, / commands, @ files or sessions')
    await root.waitFor()
  } catch (error: unknown) {
    await saveFailureShot(page, `project-create-${entry}-disabled`)
    const workspace = await scaffold.ctx.workspaceRegistry.resolveByPath(directory)
    const projects = scaffold.ctx.workspaceRegistry.projects
    const activePanel = await page.evaluate(() => {
      const host = document.querySelector('[data-main-panel]')
      const composer = document.querySelector('[data-composer-input]')
      return {
        phase: document.querySelector('[data-project-home]')?.getAttribute('data-phase'),
        panel: host?.getAttribute('data-main-panel'),
        composer: composer?.outerHTML,
        notices: [...document.querySelectorAll('[role="alert"]')].map(node => node.textContent),
      }
    })
    console.info('Project creation evidence', {
      activePanel, warnings,
      workspaceId: workspace?.id,
      primarySessionId: scaffold.ctx.agents.list().find(agent => projects.ownerOf(agent.id) === workspace?.id)?.id,
    })
    throw error
  }

  const settled = scaffold.whenTurnSettled()
  await writeComposerDraft(page, input, PROMPT)
  const results = panel.locator('[data-graph-results]')
  try {
    await input.press('Enter')
    await results.waitFor()
    expect(await root.isVisible()).toBe(false)
  } finally {
    adapter.release.resolve(undefined)
  }
  const sessionId = await settled
  const workspace = await scaffold.ctx.workspaceRegistry.resolveByPath(directory)
  expect(workspace).toBeDefined()
  expect(scaffold.ctx.workspaceRegistry.projects.ownerOf(sessionId)).toBe(workspace?.id)
  expect(adapter.requests).toHaveLength(1)
  expect(JSON.stringify(adapter.requests[0]?.messages)).toContain(PROMPT)
  await results.getByText(REPLY, { exact: true }).waitFor()
  const evidence = process.env.PCS_REL_EVIDENCE_PATH
  if (evidence) {
    await mkdir(evidence, { recursive: true })
    await page.screenshot({ path: join(evidence, `project-create-${entry}.png`), animations: 'disabled' })
  }
  await page.getByRole('button', { name: 'Collapse conversation', exact: true }).press('Enter')
  await results.waitFor({ state: 'hidden' })
  await root.waitFor()
  await expect.poll(() => root.evaluate(node => node === document.activeElement)).toBe(true)
  await page.keyboard.press('Enter')
  await panel.locator('[data-project-history]').getByText(REPLY, { exact: true }).waitFor()
  expect(navigations).toBe(0)
  expect(adapter.requests).toHaveLength(1)
  expect(warnings).toEqual([])
}, 90_000)
