/** Local text delivery excludes private project data and oversized responses. */
import { expect, it } from 'vitest'
import { SessionController } from '../src/index.ts'
import { displayableArtifact } from '../src/project-content.ts'

it('requires a positive delivery byte limit', () => {
  expect(SessionController.Config({}).artifactTextMaxBytes).toBe(1024 * 1024)
  expect(SessionController.Config({ artifactTextMaxBytes: 64 }).artifactTextMaxBytes).toBe(64)
  expect(() => SessionController.Config({ artifactTextMaxBytes: 0 })).toThrow()
})

it.each([
  ['.config/notes', 'text'], ['dir/.env', 'text'], ['file.pem', 'text'], ['dir/credentials.json', '{}'],
  ['report.md', 'password = example'], ['report.md', '密钥：示例'], ['report.md', 'token: example'],
  ['report.md', 'text\0binary'], ['report.md', 'https://name:example@localhost'],
])('withholds private or non-text content in %s', (path, body) => {
  expect(displayableArtifact(path, body)).toBe(false)
})

it('allows empty and ordinary UTF-8 reports', () => {
  expect(displayableArtifact('reports/empty.md', '')).toBe(true)
  expect(displayableArtifact('reports/2026.txt', '合计 120 件。\n')).toBe(true)
})
