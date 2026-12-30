/** Pin local redistributable notices to the installed package and verify the bytes before copying. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { noticeSupplement, verifyNotice } from './notice-supplements.ts'

const packages = [
  ['@koromix/koffi-win32-x64', '3.1.1', 'MIT'],
  ['@earendil-works/pi-ai', '1.3.0', 'MIT'], ['@earendil-works/pi-telemetry', '1.3.0', 'MIT'],
  ['standardwebhooks', '1.1.1', 'MIT'],
  ['@aws-sdk/credential-provider-http', '3.972.74', 'Apache-2.0'],
  ['@aws-sdk/credential-provider-login', '3.972.79', 'Apache-2.0'],
  ['@aws-sdk/nested-clients', '3.997.46', 'Apache-2.0'],
  ['proxy-agent-negotiate', '1.1.0', 'MIT'],
  ['@xterm/headless', '6.0.0', 'MIT'], ['@xterm/addon-serialize', '0.14.0', 'MIT'],
  ['sherpa-onnx-node', '1.13.8', 'Apache-2.0'], ['sherpa-onnx-win-x64', '1.13.8', 'Apache-2.0'],
  ['fontkit', '2.0.4', 'MIT'], ['brotli', '1.3.3', 'MIT'], ['dfa', '1.2.0', 'MIT'], ['saxes', '6.0.0', 'ISC'],
] as const

it.each(packages)('includes the pinned license text for %s@%s', (name, version, license) => {
  const notice = noticeSupplement({ name, version, license })
  if (!notice) throw new Error('No matching notice for ' + name)
  const bytes = readFileSync(notice.path)
  const text = bytes.toString('utf8')
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(notice.sha256)
  expect(text).toMatch(license === 'MIT' ? /permission is hereby granted/iu :
    license === 'ISC' ? /permission to use, copy, modify/iu : /end of terms and conditions/iu)
  expect(text).not.toContain('<copyright holders>')
  expect(() => { verifyNotice(notice, bytes) }).not.toThrow()
  expect(() => { verifyNotice(notice, Buffer.from('damaged')) }).toThrow(/notice digest/iu)
  expect(noticeSupplement({ name, version: version + '-other', license })).toBeUndefined()
  expect(() => noticeSupplement({ name, version, license: 'unrelated' })).toThrow(/license mismatch/iu)
})

it('preserves attribution sources and leaves unknown identities for review', () => {
  expect(noticeSupplement({ name: 'unrecognized', version: '1.0.0', license: 'MIT' })).toBeUndefined()
  expect(noticeSupplement({ name: 'standardwebhooks', version: '1.1.1', license: 'MIT' })?.review).toBe(true)
  expect(noticeSupplement({ name: '@earendil-works/pi-ai', version: '1.3.0', license: 'MIT' })?.review).toBe(false)
})
