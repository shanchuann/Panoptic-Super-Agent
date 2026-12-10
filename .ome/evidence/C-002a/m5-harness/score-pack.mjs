import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { order } from './protocol.mjs'

assert.equal(process.argv.length, 6, 'Expected evidence root, result root, scoring directory, and private map')
const [evidence, resultRoot, scorer, privateMap] = process.argv.slice(2).map(path => resolve(path))
const mappingPath = relative(scorer, privateMap)
assert.ok(isAbsolute(mappingPath) || mappingPath === '..' || mappingPath.startsWith('..' + sep),
  'Private mapping must be outside the scoring directory')
const deliverables = {
  T1: ['review.md', 'recommendations.md', 'test-plan.md', 'workspace-test.txt'],
  T2: ['review.md', 'project-inbox-tests.txt'],
  T3: ['review.md', 'raw output and exit codes for all four checks'],
}
const redact = (text, pair) => text
  .replaceAll(new RegExp(pair + '-[AB]', 'gi'), '[trial]')
  .replaceAll(/https?:\/\/[^\s"'<>]+\?[^\s"'<>]+/g, '[redacted URL]')
  .replaceAll(/(?:Bearer\s+|(?:sk|gho|ghp)[_-])[A-Za-z0-9_.-]+/gi, '[redacted credential]')
  .replaceAll(/(?:[A-Z]:[\\/]|\/)(?:[^\s"`<>]*[\\/])*superagent-m5-(?:results|trials)[\\/][^\s"`<>]+/gi, '[trial path]')

const mapping = {}
await mkdir(scorer)
for (const [index, left] of order.filter((_, i) => i % 2 === 0).entries()) {
  const pair = left.slice(0, -2)
  const labels = randomInt(2) ? ['X', 'Y'] : ['Y', 'X']
  for (const [i, arm] of ['A', 'B'].entries()) {
    const id = pair + '-' + arm
    const label = String(index + 1).padStart(2, '0') + '-' + labels[i]
    const source = join(resultRoot, id)
    const target = join(scorer, label)
    const files = await readdir(source, { withFileTypes: true })
    await mkdir(target)
    for (const f of files) {
      if (!f.isFile() || !/^[a-zA-Z0-9_.-]+\.(md|txt|log)$/.test(f.name)) continue
      await writeFile(join(target, f.name), redact(await readFile(join(source, f.name), 'utf8'), pair))
    }
    const patch = await readFile(join(evidence, id, 'final.patch'), 'utf8')
    await writeFile(join(target, 'final.patch'), redact(patch, pair))
    await writeFile(join(target, 'score.json'), JSON.stringify({
      task: id.slice(0, 2), required: deliverables[id.slice(0, 2)],
      correctness: null, evidence: null, completeness: null, specificity: null, checks: null, rationale: '',
    }, null, 2))
    mapping[label] = id
  }
}
await writeFile(privateMap, JSON.stringify(mapping, null, 2), { flag: 'wx' })
