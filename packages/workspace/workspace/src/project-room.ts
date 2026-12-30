/** Fold local owner controls without giving archived projects a live roster. */
import type { ProjectRecord } from './project-model.ts'
import type { ProjectRoomView, ProjectRoomInvite } from './types.ts'

/**
 * Collect the current Lead's replies and outstanding room actions in audit order.
 * @param record - One project, including any imported historical audit.
 * @returns A detached view with cursor and pending item positions.
 */
export function roomView(record: ProjectRecord): ProjectRoomView {
  const invites = new Map<number, ProjectRoomInvite>()
  const mentions = new Map<number, ProjectRoomView['mentions'][number]>()
  const replies: ProjectRoomView['replies'][number][] = []
  const former = new Map<ProjectRoomView['removed'][number], string>()
  const artifacts = new Map(record.artifacts.map(item => [item.id, item]))
  const shared = new Map<ProjectRoomView['sharedFiles'][number]['artifactId'], ProjectRoomView['sharedFiles'][number]>()
  let readThrough = -1
  record.audit.forEach(({ room, actor, at, sessionId }, position) => {
    if (!room || actor !== 'local-owner' || sessionId !== record.sessionId) return
    switch (room.kind) {
      case 'invite-member':
        invites.set(position, { position, name: room.name, role: room.role })
        break
      case 'revoke-invite':
      case 'accept-invite':
        invites.delete(room.position)
        break
      case 'remove-member':
        former.set(room.memberId, room.name)
        break
      case 'read-room':
        readThrough = Math.max(readThrough, room.seq)
        break
      case 'mention':
        mentions.set(position, { position, at, member: room.member, text: room.text })
        break
      case 'resolve-mention':
        mentions.delete(room.position)
        break
      case 'reply-message':
        replies.push({ position, at, seq: room.seq, text: room.text, excerpt: room.excerpt,
          ...(room.mention === undefined ? {} : { mention: room.mention }) })
        if (room.mention) mentions.set(position, { position, at, member: room.mention, text: room.text })
        break
      case 'share-file': {
        const artifact = artifacts.get(room.artifactId)
        if (artifact) shared.set(artifact.id, { position, artifactId: artifact.id, path: artifact.path,
          version: artifact.version, sha256: artifact.sha256, ...(artifact.bytes === undefined ? {} : { bytes: artifact.bytes }),
          status: artifact.status })
        break
      }
      case 'unshare-file':
        shared.delete(room.artifactId)
        break
    }
  })
  return { leadId: record.sessionId, readThrough, invites: [...invites.values()], replies, mentions: [...mentions.values()],
    removed: [...former.keys()], formerNames: Object.fromEntries(former), sharedFiles: [...shared.values()] }
}
