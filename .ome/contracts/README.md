# Contract index

English | [中文](README.zh.md)

These contracts define how the key interfaces in the design behave. Use them to implement and test each interface. The design and architecture decision records explain the rationale.

| Priority | Document | Scope |
|---|---|---|
| P0 | [project-state.md](project-state.md) | Relationships and state transitions for projects, tasks, Runs, events, artifacts and approvals |
| P0 | [project-conversation.md](project-conversation.md) | Main conversation in a local project, execution routing, evidence and recovery |
| P0 | [agent-runtime.md](agent-runtime.md) | Three loops, Run lifecycle, checkpoints, cancellation and idempotent recovery |
| P0 | [context-assembly.md](context-assembly.md) | Context sources, budget, priorities, required material and source references |
| P1 | [memory-lifecycle.md](memory-lifecycle.md) | Memory scope, validity, writes, conflicts, invalidation and deletion |
| P1 | [capability-approval.md](capability-approval.md) | Scope, validity, approval and audit of capability grants |
| P1 | [side-agent.md](side-agent.md) | Side threads, snapshots, explicit transfer to the main thread and isolation requirements |

When a contract changes, update the corresponding design, [DECISIONS](../DECISIONS.md) and tests together.
