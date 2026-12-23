/** Literal controls never accept an executable expression or wider sandbox arguments. */
import { expect, it } from 'vitest'
import { projectControlCall } from '../src/contracts.ts'

it('separates project control data from programs', () => {
  expect(projectControlCall({ code: 'return await tools.project_plan({"goal":"Review"});' }))
    .toEqual({ name: 'project_plan', args: { goal: 'Review' } })
  for (const code of [
    'await tools.write({})', 'await tools.project_plan({goal: f()})', 'await tools.read({}); await tools.shell({})',
    'await tools.project_plan({}); await tools.project_task({})', 'await tools.project_task(input)',
  ]) expect(projectControlCall({ code })).toBeUndefined()
  expect(projectControlCall({ code: 'await tools.read({})', sandbox_permissions: 'require_escalated' })).toBeUndefined()
  expect(projectControlCall(null)).toBeUndefined()
})
