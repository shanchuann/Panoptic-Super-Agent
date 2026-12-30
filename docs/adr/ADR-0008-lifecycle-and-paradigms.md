# ADR-0008 Project lifecycle and task routing

English | [中文](ADR-0008-lifecycle-and-paradigms.zh.md)

- Status **Accepted**. On 2026-11-07 the user asked for separate intake, task and delivery stages, a quick start on revisions using existing work, and methods tailored to the task.
- Decision maker User | Recorded by Lead | Basis [lifecycle.md](../../.ome/design/lifecycle.md), [task-paradigms.md](../../.ome/design/task-paradigms.md), [projects.md](../../.ome/design/projects.md) and the oh-my-software-engineering skill
- Related decisions ADR-0006 (coordination topologies), ADR-0007 (evolvability), ADR-0009 (event-driven runtime)

## Background

The original design had a single execution stage. After receiving the goal, the system immediately split it into tasks and began work. Limited discovery could leave the specification out of step with the user's idea. Delivery and maintenance lacked a separate stage. The user requested distinct interactions for intake, work, delivery and iteration, with routing to the right method for each task.

## Decision

### L1 Four lifecycle stages

~~~text
问询（Discovery/Spec） 至 任务（Build） 至 交付（Deliver/Maintain） 至 迭代（Iterate）
~~~

- Discovery and specification clarify goals, exclusions, success criteria, constraints and references. Produce the Brief, Spec, exclusions, acceptance criteria and plan summary for a single confirmation.
- Build is the main interaction stage. The graph, board and inbox support deleting, improving, inserting, reassigning and taking over tasks.
- Delivery and maintenance cover acceptance, five items from one build (code, documentation, screenshots, deployment and version), a maintenance plan, a rollback point and a cold-start test.
- Iteration inherits the Brief, Spec, memory, artifacts and task baseline. Run only changed tasks and affected downstream tasks.

Discovery maps to draft, intake and planning. Build maps to active. Delivery maps to verifying and delivered. Iteration maps to iterating.

### L2 Task playbook registry

- Separate the choices. **Task type selects the playbook and determines how to work.** Scale and evidence determine participants, topology and parallelism.
- P1 specifies six types, research, code, doc, data, design and ops. Each has default steps, allowed tools, skills, validators and a default topology.
- Apply rules first and consult a small classifier if confidence is low. Record type, playbook, mode and rationale for each choice.
- Split mixed work into typed subtasks for the Lead to combine.
- Register a playbook, validator and skill set for a new type. Leave the kernel unchanged (ADR-0007).

### L3 Pluggable skill presets

- The six skill packs cover text, tables and data, images, frontend, backend and code management.
- Enable by project or task type. Allow installation, removal and disabling independently of the kernel. Pin versions per project for reproducibility.

### L4 Manage task changes

- Record every deletion, improvement or insertion as an event. Assess dependencies, the critical path, duration and whether to seek confirmation again.
- Require explicit changes to acceptance criteria.
- Let users take over at any time and record the handoff in the audit log.

### L5 Reuse work in later iterations

- Inherit the Brief, Spec, L4 profile, decisions and constraints, artifact baseline and task graph.
- Confirm only what changes this time and what stays the same.
- Skip completed tasks. Run changed work and affected downstream tasks only.
- Require at least 60% reuse, passing regression checks and retention of previous versions.

## Alternatives considered

| Alternative | Reason for rejection |
|---|---|
| Keep one execution stage | Gaps in discovery cause expensive rework. Delivery and maintenance lack checks. |
| Ask questions indefinitely | Long questionnaires overwhelm users. Limit each round to three questions, allow skipping and offer quick or in-depth modes. |
| Assign one topology per task type | Tasks of the same type vary in scale. Playbooks and topologies must vary independently. |
| Hardcode skills | Projects could neither replace nor remove them, contrary to ADR-0007. |
| Start each revision from scratch | This discards existing assets. Reuse prior work and run the changes. |

## Consequences and risks

- Clarifying uncertainty early helps the Spec reflect the original idea, sets acceptance checks for delivery and speeds up revisions.
- Intake adds interaction time. Playbooks and skill pack versions require maintenance.
- Limit lengthy intake with the three-question cap and quick mode. Address wrong classifications with rules first, manual overrides and audit. Pin and evaluate skill packs to manage quality differences.
