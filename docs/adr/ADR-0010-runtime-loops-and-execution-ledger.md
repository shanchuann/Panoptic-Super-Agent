# ADR-0010 Runtime loops, execution ledger and capability grants

English | [中文](ADR-0010-runtime-loops-and-execution-ledger.zh.md)

- Status **Accepted**. Revised on 2026-11-08 after the v1.1 design review and technical roadmap report.
- Decision maker Project team | Recorded by Lead | Basis [manual.md](../../.ome/manual/manual.md), [.ome/contracts](../../.ome/contracts/README.md), [ADR-0006](ADR-0006-collaboration-model.md) and [ADR-0007](ADR-0007-evolvability-contract.md)
- Related decisions ADR-0003 (project domain), ADR-0005 (memory), ADR-0009 (event runtime)

## Background

Version 1.1 defined the project domain, event logs, context packages, five levels of memory, capability contracts and verification-first development. External reviewers and an engineering report identified six issues. The project lifecycle was too closely coupled to everyday interaction. Task state and knowledge state were still intertwined. Memory weights served too many purposes. Context compression lacked a fidelity contract. Tool permission rules conflicted. The first phase covered too much.

The engineering report recommended retaining DeepSeek Harness as the runtime, keeping LangGraph, Temporal, A2A and Mem0 outside the core, and adding an execution ledger, capability grants and observability.

## Decision

### D1 Three independent loops share project state

- The **interaction loop** interprets natural language and chooses a direct reply, task creation, task modification or clarification. Routine questions stay outside the formal lifecycle.
- The **execution loop** handles task planning, tool calls, checkpoints, replanning and verification.
- The **learning loop** extracts, merges, invalidates and forgets memories using events, artifacts and Run results.
- The loops share project state and have independent lifecycles. Create a task only for an intent that requires execution or a project change.

### D2 Interaction router

- The four outcomes are a direct answer, a new task, a change to a task or a request for clarification.
- Apply rules first. At low confidence use a small classifier. Record the type, rationale and decision maker each time.
- A task request requires a goal and at least one acceptance criterion. Ask for missing information before creating a task.

### D3 Execution ledger and idempotency

- For each call that can have a side effect, record the execution and tool IDs, idempotency key, input hash, status, start and commit times, and result reference.
- Require **at-least-once execution, idempotent effects and a durable execution ledger**. Exactly-once tool invocation cannot be guaranteed.
- On recovery, return stored results for committed records. For uncommitted work, check or retry according to the tool policy.

### D4 Checkpoints and recovery

- A checkpoint records Run and task IDs, step, context and plan versions, completed and pending tools, artifacts, approval state and memory snapshot version.
- After a crash, model requests can be repeated and read-only tools are generally repeatable. Consult the ledger before handling any tool with side effects.
- A recovered task must identify completed and outstanding work, the next action and the location of the evidence.

### D5 Capability grants

- A grant applies to a user, executor or single Run. Its scope covers project, capability, resource path or domain, expiry, call count and byte limit.
- Writes may continue within an authorized part of the project workspace. Writes outside it, irreversible operations and external sends still require approval.
- Trusted code makes permission decisions independently of the model. Validate call structure, check grants and then assess risk and approval requirements.

### D6 Observability

- Use OpenTelemetry to trace project requests, task Runs, context assembly, memory retrieval, model requests, tool execution, verification and memory consolidation.
- Record IDs, models, token counts, tools, risks, approvals, duration and retries.
- By default omit full prompts, raw tool content, keys and sensitive personal information.

### D7 Storage strategy

- Start with local data using the storage domain and SQLite. For vector retrieval, begin with a local extension or lightweight index.
- Consider PostgreSQL and pgvector later for multiple devices or larger data sets. Phase I can operate without them.
- Keep memory, project and context contracts independent of storage backends. Replacements must preserve semantics.

### D8 Deferred work

- Phase I excludes Temporal, A2A, temporal graph memory such as Graphiti and Mem0 as the core memory engine.
- Keep adapter interfaces available for later evaluation against actual needs.

### D9 Phase I release requirements

- Demonstrate project creation, a code change, a crash, restart, recovery, continuation, verification and memory consolidation end to end.
- Never commit the same effect twice. Require acceptance evidence independent of the model’s own claims.

## Alternatives considered

| Alternative | Reason for rejection |
|---|---|
| Replace the runtime with LangGraph | Its loop, sessions and tools overlap with Harness. Migration costs exceed the benefits. |
| Adopt Temporal immediately | Phase I lacks hours-long background workflows. Adoption is costly and Activity effects still need idempotency. |
| Use Mem0 as the core memory engine | Its data model does not match the project domain. It can serve as an extraction adapter without becoming authoritative. |
| Confirm every file write | This interrupts continuous coding even in an authorized workspace. |
| Force all interaction through the project lifecycle | A formal process for routine questions makes interaction rigid. |
| Promise exactly-once tool calls | External systems cannot guarantee this in general. Use at-least-once execution with idempotency. |

## Consequences and risks

- Separate routine interaction from execution and memory from task state. Define recovery and effect deduplication explicitly. Make permissions grantable and auditable.
- Implement routing, ledger, grants and tracing. Add identifiers and version fields to the data model.
- Prioritize rules and manual overrides for classification errors. Archive and clean the ledger by project as it grows. Offer project defaults when grants become too granular.

## When to reconsider

- If ledger maintenance costs exceed the benefits, narrow it to tools that have external side effects.
- Reevaluate Temporal and A2A when a stable, widely adopted workflow engine or agent interoperability standard emerges.
- Migrate to PostgreSQL and pgvector when local storage can no longer handle the data volume.
