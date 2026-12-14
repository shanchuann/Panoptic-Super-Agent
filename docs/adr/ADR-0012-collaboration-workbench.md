# ADR-0012 Collaboration workbench

English | [中文](ADR-0012-collaboration-workbench.zh.md)

- Status **Accepted** (2026-12-05)
- Decision owner project maintainer. The maintainer approved D4 and confirmed the member identities and MVP scope on 2026-12-05. On 2026-12-06, the maintainer approved the member permission presets below.

## Context

P1 uses one agent and supports a single handoff. The experimental team package provides members, tasks, and message delivery. The project guard currently covers the main session, so member tool calls need project Run attribution, approval, and recovery before the workbench can ship. The [capacity measurement](../../.ome/evidence/C-002a/capacity-report.json) found that recording 200 full 64 KB messages adds about 13 MB to the log and about 13 MB to its checkpoint. Deterministic excerpts keep the feed bounded and replayable.

## Decision

- **D1 Project scope.** Each project has one collaboration room led by its main session. The project composer and team chat share that session.
- **D2 PCS entry.** Since 2026-12-12, the PCS Web profile includes collaboration. The Host plugin remains disabled by default in other profiles. Set `PCS_COLLABORATION=0` to omit automatic integration. Release requires the member guards and real data connection in [C-002b](../../.ome/tasks/C-002b.md), plus the P1 journey regression with the flag off.
- **D3 Messages as control signals.** Messages coordinate work. Only team task operations and project services change task or delivery state. Record the existing `team/message/queued` and `team/message/delivered` events. Store the full body through 2 KB. Above 2 KB, store the first 500 characters, a structured truncation marker, and `messageId` and `targetId` references. The target session retains the full body. A missing or archived target displays the excerpt and marks the original unavailable. Exports include the event summary and references.
- **D4 Task ownership and closure.** Each team task belongs to a project task. The team board shows execution progress and the project domain owns delivery status. Refuse to start a Run without a task mapping. Ordinary parent completion reports open children. Forced closure ends child Runs, confirms cleanup and reconciles side effects, then closes the child tasks before closing the parent. The closure reasons are `completed`, `superseded`, `cancelled`, and `deleted`.
- **D5 MVP input.** The MVP lets the project owner create members and assign tasks through audited Host commands. The project composer defaults to the Lead. Owners may select a member or request one rule-based handoff to an idle Workspace Write specialist. Members coordinate with peers through the Lead. Pause, interruption, and the remaining governance controls follow the initial commands and routing.
- **D6 Blackboard.** Defer the M2 blackboard until the D9 pass^k A/B evidence required by ADR-0006 is available. A2A, external agents, and cross-device collaboration remain outside the MVP.

Members inherit restricted project identities. The member session is the tool executor and ledger actor. Approval records identify the initiating session, team, and Lead or member role. Only the project owner can approve requests. The Lead and members can initiate them. Members use the same native work tools as the Lead. The Host denies and audits member attempts to create members, change the roster, approve requests, or manage plugins or configuration.

The team default is `workspace-write`. The guard permits writes within an assigned Run’s authorized paths in the workspace. It requires owner approval for other writes within the workspace and for high-risk operations, and denies writes outside the workspace. The owner can select Full access (`danger-full-access`) after the existing risk confirmation. Full access permits writes outside the workspace and skips per-operation approvals. A team setting applies to future members. Existing members switch individually through the same preset controls. Record the owner, team, previous and selected preset, time, and Full access confirmation. Both presets retain member identity checks, Run attribution, operation auditing, and ADR-0010 recovery and reconciliation.

## Delivery and evidence

[C-002a](../../.ome/tasks/C-002a.md) starts with a read-only client and test-only fixtures. C-002b starts after PR #114 merges and verifies the live projection, guard inheritance, cancellation, and restart reconciliation. The [workbench design](../../.ome/design/workbench.md) specifies the event ordering, acceptance tests, and value baseline. C-002c adds commands, direct addressing, and governance. Automatic parallel work still requires a passing value baseline.
