import assert from 'node:assert/strict'
import { readSessions } from './observations.mjs'

export function leadInput(lead, members) {
  return lead + '\n\nCreate exactly two fresh teammates using spawn_teammate. Pass each prompt verbatim, without its JSON quoting or any extra text. Wait for their results, then synthesize and run the checks in the lead task.\n'
    + JSON.stringify(members, null, 2)
}

export function verifyDispatch(sessions, expected) {
  assert.equal(sessions.length, 3, 'Expected a Lead and two member sessions')
  const lead = sessions.find(session => session.header.delegationDepth === 0)
  assert.ok(lead && sessions.every(session => !session.torn), 'Missing Lead or incomplete journal')
  const calls = lead.events.filter(event => event.type === 'tool/call' && event.data.name === 'spawn_teammate')
  assert.equal(calls.length, 2, 'Expected exactly two spawn calls')
  const roster = lead.events.filter(event => event.type === 'team/member' && event.data.member.phase === 'active')
  assert.equal(roster.length, 2, 'Expected exactly two active member records')
  assert.equal(new Set(roster.map(event => event.data.member.id)).size, 2, 'Members must use distinct sessions')
  for (const [role, prompt] of Object.entries(expected)) {
    const args = calls.map(event => JSON.parse(event.data.arguments)).filter(call => call.name === role)
    assert.equal(args.length, 1, 'Missing or duplicate spawn for ' + role)
    assert.ok(args[0].prompt === prompt && (args[0].context ?? 'fresh') === 'fresh', 'Spawn payload differs for ' + role)
    const rows = roster.filter(event => event.data.member.name === role)
    assert.equal(rows.length, 1, 'Missing or duplicate roster entry for ' + role)
    const member = sessions.find(session => session.header.id === rows[0].data.member.id)
    assert.ok(member && member.header.delegationDepth === 1 && !member.header.isSeeded, 'Missing fresh session for ' + role)
    const first = member.events.find(event => event.type === 'user/message')
    assert.ok(first?.data.source?.kind === 'user' && first.data.id !== undefined && member.events.some(entry =>
      entry.type === 'agent/inbox/spliced' && entry.data.inserted.some(message => message.id === first.data.id)),
    'First member input must be the dispatched user message')
    const delivered = first.data.content
    assert.ok(Array.isArray(delivered) && delivered.length === 1 && delivered[0].type === 'text'
      && delivered[0].text === prompt, 'Durable member input differs for ' + role)
  }
  return { exact: true, members: Object.keys(expected) }
}

export async function dispatchMembers(home, expected) {
  return verifyDispatch(await readSessions(home), expected)
}
