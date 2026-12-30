/** Resolve only the runtime dependencies of the public PCS carrier from the local installation. */
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { z } from 'zod'

const name = z.string().regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9_][a-z0-9._-]*$/iu)
const deps = z.record(name, z.string()).optional()
const manifest = z.looseObject({
  name, version: z.string().min(1), dependencies: deps, optionalDependencies: deps, peerDependencies: deps,
  peerDependenciesMeta: z.record(name, z.looseObject({ optional: z.boolean().optional() })).optional(),
  os: z.array(z.string()).optional(), cpu: z.array(z.string()).optional(),
  files: z.array(z.string()).optional(), license: z.unknown().optional(), bin: z.unknown().optional(),
})
type Manifest = z.infer<typeof manifest>

/** Physical package and its exact dependency edges, never serialized into the customer copy. */
export interface RuntimePackage {
  readonly location: string
  readonly local: boolean
  readonly meta: Manifest
  readonly dependencies: Map<string, RuntimePackage>
}

function inside(parent: string, child: string): boolean {
  const suffix = relative(parent, child)
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep)
}

function resolvedDependency(root: string, base: string, key: string): string | undefined {
  for (let here = base; ; here = dirname(here)) {
    if (basename(here) === '.pnpm') return
    if (basename(here) !== 'node_modules') {
      const dir = join(here, 'node_modules', key)
      if (existsSync(join(dir, 'package.json'))) return realpathSync.native(dir)
    }
    if (here === root || here === dirname(here)) return
  }
}

function supported(tags: string[] | undefined, value: string): boolean {
  return !tags || (!tags.includes('!' + value) && (tags.includes(value) || tags.every(item => item.startsWith('!'))))
}

function runtimeGraph(root: string): RuntimePackage[] {
  const cache = new Map<string, RuntimePackage>()
  function include(location: string, expected: string, optional = false): RuntimePackage | undefined {
    const known = cache.get(location)
    if (known) {
      if (known.meta.name !== expected) throw new Error('Unrecognized alias for ' + expected)
      return known
    }
    const installed = location.split(sep).includes('node_modules')
    if (!installed && !inside(root, location)) throw new Error('Package outside local installation: ' + expected)
    const meta = manifest.parse(JSON.parse(readFileSync(join(location, 'package.json'), 'utf8')))
    if (meta.name !== expected) throw new Error('Unexpected package at ' + expected)
    if (!supported(meta.os, 'win32') || !supported(meta.cpu, 'x64')) {
      if (optional) return
      throw new Error('Unsupported required package: ' + expected)
    }
    const item: RuntimePackage = { location, meta, local: !installed, dependencies: new Map() }
    cache.set(location, item)
    const keys = Object.keys({ ...meta.peerDependencies, ...meta.dependencies, ...meta.optionalDependencies }).sort()
    for (const key of keys) {
      const canSkip = Object.hasOwn(meta.optionalDependencies ?? {}, key)
        || (!Object.hasOwn(meta.dependencies ?? {}, key) && meta.peerDependenciesMeta?.[key]?.optional === true)
      const found = resolvedDependency(root, location, key)
      if (found === undefined) {
        if (canSkip) continue
        throw new Error('Missing ' + key + ' required by ' + expected)
      }
      const child = include(found, key, canSkip)
      if (child) item.dependencies.set(key, child)
    }
    return item
  }
  include(realpathSync.native(join(root, 'apps/cli')), '@deepseek-ai/dsh')
  return [...cache.values()]
}

function modulePath(base: string, key: string): string {
  return (base ? base + '/' : '') + 'node_modules/' + key
}

function lookup(output: ReadonlyMap<string, RuntimePackage>, directory: string, key: string): RuntimePackage | undefined {
  for (let parent = directory; ; parent = parent.slice(0, Math.max(0, parent.lastIndexOf('/node_modules/')))) {
    const installed = output.get(modulePath(parent, key))
    if (installed || !parent) return installed
  }
}

function placeNested(output: Map<string, RuntimePackage>, directory: string, key: string, child: RuntimePackage) {
  const nested = modulePath(directory, key)
  if (nested.length > 240 || output.has(nested)) throw new Error('Unresolvable Windows package layout: ' + key)
  output.set(nested, child)
}

/** Place only variants shared by every consumer that resolves inside the same root package. */
function groupPrivateDependencies(output: Map<string, RuntimePackage>) {
  const roots = new Map(output)
  for (const [directory, owner] of roots) {
    const pending = new Set([owner])
    const choices = new Map<string, Set<RuntimePackage>>()
    for (const parent of pending) {
      for (const [key, child] of parent.dependencies) {
        const variants = choices.get(key)
        if (variants) variants.add(child)
        else choices.set(key, new Set([child]))
        if (roots.get(modulePath('', key)) !== child) pending.add(child)
      }
    }
    for (const [key, variants] of choices) {
      const [only] = variants
      if (!only || variants.size !== 1 || roots.get(modulePath('', key)) === only) continue
      placeNested(output, directory, key, only)
    }
  }
}

/**
 * Keep common variants at the root, group unambiguous private dependencies and preserve nested conflicts.
 * @param root - Physical repository root with a populated local package store.
 * @returns Relative output directories whose nearest dependency always matches the same physical source.
 */
export function localWebPackages(root: string): ReadonlyMap<string, RuntimePackage> {
  const graph = runtimeGraph(root)
  const output = new Map<string, RuntimePackage>()
  const counts = new Map<RuntimePackage, number>()
  for (const item of graph) {
    for (const child of item.dependencies.values()) counts.set(child, (counts.get(child) ?? 0) + 1)
  }
  const weight = (item: RuntimePackage) => counts.get(item) ?? 0
  for (const item of graph) {
    const key = modulePath('', item.meta.name)
    const previous = output.get(key)
    if (!previous || weight(previous) < weight(item)) output.set(key, item)
  }
  groupPrivateDependencies(output)
  // Remaining conflicts must resolve directly under the consumer or an ancestor.
  for (const [directory, item] of output) {
    for (const [key, child] of item.dependencies) {
      if (lookup(output, directory, key) === child) continue
      placeNested(output, directory, key, child)
    }
  }
  for (const [directory, item] of output) {
    for (const [key, child] of item.dependencies) {
      if (lookup(output, directory, key) !== child) throw new Error('Mismatched package resolution: ' + key)
    }
  }
  return output
}
