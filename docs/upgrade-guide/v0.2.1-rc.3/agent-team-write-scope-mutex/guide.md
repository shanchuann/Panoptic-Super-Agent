---
kind: upgrade-guide
description: "Team task write-scope overlaps now prevent conflicting tasks from entering progress."
---

# Team write scopes now prevent overlapping active tasks

English | [中文](guide.zh.md)

## Change

Team task `writeScopes` previously warned about overlapping active work without rejecting it. The Team Host now rejects a claim or reassignment that would put overlapping workspace-relative scopes in progress, returns `TEAM_TASK_WRITE_CONFLICT`, and records the denial on the owning project. This affects users of the experimental Agent Team task board.

## Migration

1. Add disjoint workspace-relative `writeScopes` to concurrently assigned tasks, or add a dependency when one task must wait for another. Tasks without a write scope do not participate in overlap checks.
2. If a task command returns `TEAM_TASK_WRITE_CONFLICT`, inspect the active task named in the error and project audit, then release or complete it before retrying.
3. Confirm the task remains pending after rejection and the project audit records `TEAM_TASK_WRITE_CONFLICT`.