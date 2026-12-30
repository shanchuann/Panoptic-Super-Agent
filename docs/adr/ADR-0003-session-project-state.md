# ADR-0003 Session and project state

English | [中文](ADR-0003-session-project-state.zh.md)

- Status **Accepted**. The user confirmed this approach on 2026-11-07.
- Decision maker User | Recorded by Lead | Basis [.ome/DESIGN.md](../../.ome/DESIGN.md), [.ome/design/projects.md](../../.ome/design/projects.md), [.ome/research/06-repo-seams.md](../../.ome/research/06-repo-seams.md) and ADR-0002.
- Related decisions ADR-0005 (memory) and ADR-0004 (model gateway).

## Background

The foundation persists append-only Session events (V4, `SessionEventMap`) and non-Session storage domains (`ctx.storageDomain`). A project spans Sessions and owns goals, a task tree, artifacts, approvals, resource limits and an audit trail. The closest existing entity, `Workspace`, associates a named directory with Sessions. It is keyed by path, lives on the Host, is invisible to models and has no goals, tasks or artifacts.

The user wants to create projects in natural language and organize work by project. The agent handles decomposition, assignment, execution and delivery. Sessions record execution within a project.

## Decisions

### D1 Append-only Sessions and a separate project domain

- Keep the `packages/core/session` event log and persistence format. Preserve physical frames, generation filenames and the adjacent v0 through v4 migration chain as required by ADR-0002.
- Create a separate `storageDomain` using `defineDomain({ name: 'project', version: 1 })`. The proposed primary tables are project, goal, task, task_dependency, run, artifact and audit_event. See [projects.md §9](../../.ome/design/projects.md).
- **Keep projectId out of `SessionHeader`.** The header is strictly stamped by `SessionHeader.version`. Adding a field would change a persisted type for every reader. Store the association in the project domain, mapping each project to `sessionIds` as the workspace does.
- Project records refer to execution through `sessionId`, event sequence numbers and artifact IDs. The Session log has no reverse dependency on projects.

### D2 States and transition guards

Project and Goal capture intent. Task and Run cover scheduling. Artifact represents delivery and Approval represents governance.

```text
Project  : draft 至 intake 至 planning 至 active ⇄ paused 至 verifying 至 delivered 至 iterating 至 archived（failed 分支）
Goal     : draft 至 active 至 achieved | failed | superseded
Task     : backlog 至 ready 至 assigned 至 running ⇄ waiting_input 至 verifying 至 done | failed | blocked | cancelled
Run      : queued 至 provisioning 至 running ⇄ paused 至 succeeded | failed | limit_stopped | cancelled | timed_out
Artifact : draft 至 candidate 至 verified 至 delivered | rejected
Approval : requested 至 granted | denied | expired
```

- Record each transition as a project event such as `task.state_changed`, `run.ended` or `verification.recorded` so the state can be replayed.
- A Task becomes ready once dependencies are complete and write scopes do not conflict. Assignment requires a role preset, resource limits and acceptance criteria. Verification requires committed artifacts and nonempty evidence. Completion requires an L0 pass, an L1 pass with evidence, or L2 sign-off. A blocked Task must identify what is missing.
- Save uncommitted artifacts before pausing a Run and retain its checkpoint.

### D3 Continuous goal-driven work

- Reuse `ctx.goals` with one goal per Session, 256 rounds by default, and the turn-boundary continuation in `goal-round-driver`.
- Associate one goal with each execution Session. Stop when the time or step budget runs out, the round limit is reached, N consecutive rounds produce no new evidence, or the user pauses work.
- The project domain records limits and usage independently of prompts. Costs are outside the accounting scope.

### D4 Archiving and consistency

- Observe `workspace/session-activity` and `workspace/session-stop` so that a project cannot be archived while subtasks are still running.
- Reconcile the project domain against the queue and active Runs daily. Mark a running task with no active execution as `blocked` and record why.
- Support project export and deletion from the outset. Export the brief, plans, task states, artifact list, decision records and source index. Cascade deletion through the project and memory namespaces and retain deletion audit metadata.

## Alternatives considered

| Alternative | Reason for rejection |
|---|---|
| Represent project state in Session logs | Cross-Session state would require changes to the Session format and event semantics, contrary to ADR-0002 |
| Extend workspaces into projects | Workspaces are path-keyed, Host-only and hidden from models. The change would exceed the scope of adding a domain |
| Add projectId to `SessionHeader` | Changes the durable header and all readers, with the highest compatibility cost |
| Introduce an external task orchestrator | Conflicts with local-first operation. v0.1 has no multi-tenant requirement |

## Consequences and risks

- Benefits. Project state supports queries, aggregation and export. Released Session data remains compatible. Both components can evolve independently.
- Cost. A new domain, service, Remote controller and Client slot require engineering work. Writes to project and Session records require a single entry point and reconciliation.
- Risks. Keep project state aligned with execution by writing project events at a single server entry point and reporting Run completion at the end. Bound the data loaded when opening a storage domain by moving archived projects out of the active domain.

## Revisit conditions

- The foundation offers an official project or cross-Session entity with matching semantics.
- Project or task volume exceeds storage-domain capacity and requires an external database.
- Security or compliance requires project metadata in the Session format.
