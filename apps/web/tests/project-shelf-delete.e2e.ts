/** Delete a project from the bookshelf, refuse active work, keep other projects and restore from export. */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { launchWebScaffold } from './scaffold.ts'
import { newEnglishPage, writeComposerDraft } from './support.ts'

class WaitingAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  readonly release = Promise.withResolvers<undefined>()
  override async listModels(provider: string) {
    return [{ provider, id: 'scripted', name: 'scripted' }]
  }
  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    await this.release.promise
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Waiting is finished.' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

it('deletes one project from the shelf after active work stops and restores it from an exported file', async () => {
  const scaffold = await launchWebScaffold({ panoptic: true,
    extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)) })
  onTestFinished(() => scaffold.close())
  const adapter = new WaitingAdapter()
  scaffold.ctx.effect(() => scaffold.ctx.llm.registerAdapter(['shelf-fixture'], adapter))
  await scaffold.ctx.agentDefaultModel.saveSelection({ provider: 'shelf-fixture', model: 'scripted' })
  const harborDir = join(scaffold.workspaceCwd, 'shelf-harbor')
  const gardenDir = join(scaffold.workspaceCwd, 'shelf-garden')
  await mkdir(harborDir)
  await mkdir(gardenDir)
  await writeFile(join(harborDir, 'keep.txt'), 'keep\n')
  await writeFile(join(gardenDir, 'garden.txt'), 'garden\n')
  const harbor = await scaffold.ctx.workspaceRegistry.create(harborDir, 'Harbor notes')
  const garden = await scaffold.ctx.workspaceRegistry.create(gardenDir, 'Garden log')
  const { sessionId } = await scaffold.ctx.sessionController.create({ workspaceId: harbor.id, projectConversation: true })
  await scaffold.ctx.workspaceRegistry.projects.plan(harbor.id, {
    goal: 'Prepare the harbor guide', constraints: [], steps: [
      { title: 'Read tide tables', acceptance: 'Identify the daily minimum' },
      { title: 'Write the guide', acceptance: 'Check times and sources' },
    ],
  }, 10, { actor: 'shelf-owner', commandId: 'plan', correlationId: sessionId })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 900)
  page.setDefaultTimeout(20_000)
  const errors: string[] = []
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  page.on('pageerror', (error) => { errors.push(error.message) })
  const goShelf = async () => {
    const nav = page.getByRole('navigation', { name: 'Global panels', exact: true })
    await nav.hover()
    await nav.getByRole('button', { name: 'Workspaces', exact: true }).click()
    await page.getByRole('main', { name: 'Workspaces', exact: true }).waitFor()
  }
  await page.goto(scaffold.authenticatedUrl)
  await page.getByRole('navigation', { name: 'Global panels', exact: true }).waitFor({ state: 'attached' })
  await goShelf()
  const entryShelf = page.getByRole('main', { name: 'Workspaces', exact: true })
  await entryShelf.getByRole('button', { name: 'Harbor notes', exact: true }).click()
  await entryShelf.getByRole('button', { name: 'Open workspace', exact: true }).click()
  await page.locator('[data-graph-node="task"]').first().waitFor()
  const settled = scaffold.whenTurnSettled(120_000)
  const input = page.locator('[data-composer-input][contenteditable="true"]')
  await writeComposerDraft(page, input, 'Please wait for review.')
  await input.press('Enter')
  await expect.poll(() => adapter.requests.length).toBe(1)
  await goShelf()
  const shelf = page.getByRole('main', { name: 'Workspaces', exact: true })
  const harborBook = shelf.getByRole('button', { name: 'Harbor notes', exact: true })
  await harborBook.waitFor()
  if (await harborBook.getAttribute('aria-pressed') !== 'true') await harborBook.click()
  const deleteEntry = shelf.getByRole('button', { name: 'Delete project', exact: true })
  await deleteEntry.click()
  const dialog = page.getByRole('dialog', { name: 'Delete project', exact: true })
  await dialog.waitFor()
  const copy = await dialog.textContent()
  expect(copy).toContain('Harbor notes')
  expect(copy).toContain(harborDir)
  expect(copy).toContain('permanently deletes')
  expect(copy).toContain('folder and session logs')
  expect(copy).toContain('Export or back up')
  await dialog.getByRole('button', { name: 'Delete project', exact: true }).click()
  await dialog.getByText('This project is still running. Stop active tasks before deleting it.', { exact: true }).waitFor()
  expect(scaffold.ctx.workspaceRegistry.get(harbor.id)).toBeDefined()
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await shelf.getByRole('button', { name: 'Project data', exact: true }).click()
  const data = page.getByRole('dialog', { name: 'Project data', exact: true })
  await data.getByRole('button', { name: 'Export current project', exact: true }).waitFor()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    data.getByRole('button', { name: 'Export current project', exact: true }).click(),
  ])
  const bytes = await readFile(await download.path())
  expect(bytes.length).toBeGreaterThan(0)
  await page.keyboard.press('Escape')
  await data.waitFor({ state: 'hidden' })
  adapter.release.resolve(undefined)
  await settled
  await page.waitForTimeout(1000)
  await deleteEntry.click()
  await dialog.waitFor()
  await dialog.getByRole('button', { name: 'Delete project', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await expect.poll(() => scaffold.ctx.workspaceRegistry.get(harbor.id)).toBeUndefined()
  expect(scaffold.ctx.workspaceRegistry.get(garden.id)).toBeDefined()
  expect(await readFile(join(harborDir, 'keep.txt'), 'utf8')).toBe('keep\n')
  await expect.poll(() => harborBook.count()).toBe(0)
  expect(await shelf.getByRole('button', { name: 'Garden log', exact: true }).count()).toBe(1)
  await shelf.getByText('The project was removed from the list.', { exact: false }).waitFor()
  const evidence = process.env.PCS_REL_EVIDENCE_PATH
  if (evidence) {
    await mkdir(evidence, { recursive: true })
    await page.screenshot({ path: join(evidence, 'shelf-deleted.png') })
  }
  await page.reload({ waitUntil: 'load' })
  await page.getByRole('navigation', { name: 'Global panels', exact: true }).waitFor({ state: 'attached' })
  await goShelf()
  const after = page.getByRole('main', { name: 'Workspaces', exact: true })
  await expect.poll(() => after.getByRole('button', { name: 'Harbor notes', exact: true }).count()).toBe(0)
  const gardenBook = after.getByRole('button', { name: 'Garden log', exact: true })
  expect(await gardenBook.count()).toBe(1)
  if (await gardenBook.getAttribute('aria-pressed') !== 'true') await gardenBook.click()
  await after.getByRole('button', { name: 'Project data', exact: true }).click()
  const restore = page.getByRole('dialog', { name: 'Project data', exact: true })
  await restore.locator('input[type=file]').setInputFiles({ name: 'pcs-project.json', mimeType: 'application/json', buffer: bytes })
  await restore.getByRole('button', { name: 'Choose destination', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Select Workspace Directory' })
  const restoredDir = join(scaffold.workspaceCwd, 'shelf-restored')
  await mkdir(restoredDir)
  await picker.getByRole('button', { name: 'Edit path', exact: true }).click()
  const field = picker.getByRole('textbox', { name: 'Edit path' })
  await field.fill(restoredDir)
  await field.press('Enter')
  await picker.getByRole('button', { name: 'Open', exact: true }).click()
  await restore.getByRole('button', { name: 'Confirm import', exact: true }).click()
  await restore.getByRole('button', { name: 'Download imported history', exact: true }).waitFor()
  const restored = await scaffold.ctx.workspaceRegistry.resolveByPath(restoredDir)
  expect(restored).toBeDefined()
  expect(scaffold.ctx.workspaceRegistry.projects.readProject(restored!.id)).toBeDefined()
  await expect.poll(async () => {
    const response = await page.request.get(scaffold.authenticatedUrl)
    return response.status()
  }).toBe(200)
  expect(errors).toEqual([])
  await stat(join(gardenDir, 'garden.txt'))
}, 180_000)
