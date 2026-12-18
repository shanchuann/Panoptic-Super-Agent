# ADR-0013 Super-agent regular mode and collaboration modes

English | [中文](ADR-0013-super-agent-architecture.zh.md)

- Status **Accepted** (2026-12-18)
- Decision owner project maintainer. On 2026-12-18 the maintainer accepted the recommendations: regular PCS uses a Router and Worker architecture; collaboration is an explicit mode with collaboration-platform baseline features; uncertain cases go to the inbox; automatic code review is added; external integrations and storage-compute separation are deferred.

## Context

P1 used one agent with a single handoff, and the collaboration workbench was an experimental opt-in. The maintainer described regular PCS as a super-agent architecture with a Router and Workers, with multi-agent collaboration as an explicit second mode. [runtime.md](../../.ome/design/runtime.md) already named the six super-agent traits: Router and Worker, event-driven triggers, subscription pass-through, full duplex, storage-compute separation and Watchdog. CNB, GitHub workflows, Feishu and other endpoint integrations, external triggers and storage-compute separation are out of the near-term scope. Uncertain routing or review results need a human decision rather than a guess.

## Decision

- **D1 Regular mode.** PCS is the Router: intake, triage, routing, dispatch, supervision, synthesis, verification and escalation. Workers are controlled executors with a role, tool allowlist, context packet, write scope, limits and a Run. Rules come first; the model is used only where rules cannot decide; one handoff is the default. Full duplex and in-process Watchdog stay. See [super-agent.md](../../.ome/design/super-agent.md).
- **D2 Collaboration mode.** An explicit mode with a room, roster, group chat, mentions and direct messages, threads, roles, presence, task board, files, notifications, search, permissions and audit. PCS remains the single-entry Router; the Lead in the room is the Router's host seat. The default topology is the PCS Router plus a team room; peer messages are allowed; blackboard, pipeline and hierarchy follow the D9 evidence gate. See [workbench.md](../../.ome/design/workbench.md) section 16.
- **D3 Deferrals.** CNB, GitHub workflows, Feishu and other endpoint integrations, external triggers and storage-compute separation are deferred. Interfaces remain and nothing is scheduled. W-001 keeps the internal event runtime only.
- **D4 Automatic code review.** After a task with file writes and before verification, an independent read-only Reviewer reviews the change set. Findings carry severity, file and line, evidence and a suggestion. The author fixes and the changed diff is re-reviewed, at most R rounds. Review records and evidence live in the project domain. There is no automatic commit and no automatic approval. The review engine may be the PCS-native Reviewer or the local Claude Code `/code-review` command (headless, report-only; no `--fix`, `--comment`, or `--post`). See [code-review.md](../../.ome/design/code-review.md).
- **D5 Uncertainty.** When routing or review is uncertain, evidence conflicts or permissions are unclear, the system does not guess and does not dispatch. It creates an inbox item of a sixth category, needs judgment, with the question, options, evidence and a suggestion. The related task waits until the owner answers; the answer becomes a project decision and the task resumes.

## Consequences

- Regular mode is the default P1-compatible M0 and M1 path. Collaboration mode stays explicit and its M5 evaluation is unchanged.
- The inbox has six categories; the sixth is needs judgment.
- Of the six super-agent traits, Router and Worker, full duplex and in-process Watchdog are adopted; event-driven triggers and subscription pass-through keep their internal part; external triggers and storage-compute separation are deferred.
- New design documents are [super-agent.md](../../.ome/design/super-agent.md) and [code-review.md](../../.ome/design/code-review.md). The decisions are recorded as DEC-41 to DEC-45 in [DECISIONS.md](../../.ome/DECISIONS.md).
