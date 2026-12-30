/** Self-contained dependency graphs for Windows Web assembly. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { localWebPackages } from './local-web-packages.ts'

function graph(conflict = false) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'pcs-graph-')))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const create = (folder: string, name: string, dependencies: string[] = []) => {
    const location = join(root, folder)
    mkdirSync(location, { recursive: true })
    writeFileSync(join(location, 'package.json'), JSON.stringify({
      name, version: '1.0.0', dependencies: Object.fromEntries(dependencies.map(key => [key, '*'])),
    }))
    return location
  }
  const common = ['adapter', '@example/runtime', 'data']
  const owner = 'node_modules/@example/app'
  const nested = owner + '/node_modules/'
  create('apps/cli', '@deepseek-ai/dsh', ['@example/app', 'other', ...common])
  create('node_modules/other', 'other', common)
  for (const key of common) create('node_modules/' + key, key)
  create(owner, '@example/app', conflict ? ['adapter', 'data'] : ['adapter'])
  create(nested + 'adapter', 'adapter', ['@example/runtime'])
  create(nested + 'adapter/node_modules/@example/runtime', '@example/runtime', ['data'])
  const privateData = create(nested + 'adapter/node_modules/@example/runtime/node_modules/data', 'data')
  return { root, owner, nested, privateData }
}

it('places a consistent private dependency family together without mixing equal-version physical packages', () => {
  const { root, nested, privateData } = graph()
  const output = localWebPackages(root)
  expect(output.get(nested + 'data')?.location).toBe(privateData)
  expect(output.get('node_modules/data')?.location).toBe(join(root, 'node_modules/data'))
  expect(output.get(nested + 'adapter')?.dependencies.get('@example/runtime')).toBe(output.get(nested + '@example/runtime'))
  expect(output.get(nested + '@example/runtime')?.dependencies.get('data')).toBe(output.get(nested + 'data'))
  expect([...output.keys()].filter(path => path.split('node_modules/').length > 3)).toEqual([])
})

it('keeps a conflicting child under its consumer when the root also needs the common variant', () => {
  const { root, owner, nested, privateData } = graph(true)
  const output = localWebPackages(root)
  expect(output.get(owner)?.dependencies.get('data')).toBe(output.get('node_modules/data'))
  expect(output.has(nested + 'data')).toBe(false)
  const runtime = nested + '@example/runtime'
  expect(output.get(runtime)?.dependencies.get('data')).toBe(output.get(runtime + '/node_modules/data'))
  expect(output.get(runtime + '/node_modules/data')?.location).toBe(privateData)
})

it('stops when a required implementation is absent instead of inventing a package location', () => {
  const { root } = graph()
  writeFileSync(join(root, 'node_modules/other/package.json'), JSON.stringify({
    name: 'other', version: '1.0.0', dependencies: { absent: '*' },
  }))
  expect(() => localWebPackages(root)).toThrow('Missing absent required by other')
})
