# ADR-0006 Collaboration model and coordination policy, revised

English | [中文](ADR-0006-collaboration-model.zh.md)

- Status **Accepted**. On 2026-11-07 the user chose the simplest sufficient approach with escalation based on evidence. The same day’s review of research 07 and 08 revised D1–D10.
- Decision maker User | Recorded by Lead | Basis [evolution.md](../../.ome/design/evolution.md), [projects.md §4](../../.ome/design/projects.md), [context.md](../../.ome/design/context.md), [07-memory-context-frontier.md](../../.ome/research/07-memory-context-frontier.md) and [08-agent-architecture-frontier.md](../../.ome/research/08-agent-architecture-frontier.md).
- Related decisions ADR-0003 (project domain), ADR-0004 (model gateway) and ADR-0005 (memory).

## Background

A single dispatching Lead carries the context, serializes routing and makes decisions. As projects grow, context expands, work queues up and judgment depends on one agent. The user wants collaboration to evolve while retaining a single window.

The 2026 review identified a coordinator with one handoff in Claude, Manus, Gemini and Deep Agents. It attributed much of the benefit of multiple agents to **context isolation** and much of the failure to **unshared implicit decisions**. It contrasted Anthropic’s 90.2% result with Cognition’s objections. A blackboard approach in arXiv 2507.01701 competed with static and dynamic multi-agent systems using fewer tokens. The review identified state retention as the limiting factor in long tasks, citing 13 of 46 LHTB tasks solved by the strongest model.

## Decisions

### D1 Separate three contexts

- **Conversation.** Keep goals, decisions, results and outstanding work in the user window. Keep coordination state outside conversation context.
- **Collaboration.** The project domain owns the task DAG, artifacts, evidence, approvals and events. Make state reconstructable through events and projections. Record decisions, assumptions and prohibitions explicitly.
- **Execution.** Each Worker or Run receives an independent context package without inherited history.

### D2 A shared blackboard with Lead arbitration

- Keep the project domain as the authoritative blackboard for collaboration state.
- **A rule-based scheduler performs routing. Lead retains scheduling ownership, trade-offs and arbitration.**
- **Defer task claims and leases to P2** and restrict them to homogeneous fan-out batches. In P1 assign work by capability and write scope.

### D3 Limit the coordination policy’s decision scope

- Decide **parallelism, isolation level and whether human approval is required**. Attach a mode label and rationale.
- Use rules in P1. Require at least 200 human-labeled cases before enabling a small model for borderline decisions.
- Link decisions to the measurements that triggered them, such as context utilization, failure count and number of independent subtasks.
- Audit decisions in the project domain. Show the rationale in node details and allow a project-level mode override.

### D4 Escalate the simplest sufficient approach only with evidence

- Try compaction, subtask isolation and separate handles first.
- Include the **number of implicit decisions** in escalation criteria. Prohibit parallelism on this basis only above the shared-assumption threshold. Context utilization above 70% is necessary but insufficient.
- Apply hysteresis. Switch when a signal persists or crosses a threshold. Reassess at project startup, milestones and blocking events only.
- Save a checkpoint and assemble a context package before switching. Prevent frequent switches within a Run.

### D5 Modes

| Mode | Behavior |
|---|---|
| M0 solo | A single agent executes directly |
| M1 orchestrator | Rule-based scheduling with one handoff, including fan-out. Default |
| M2 blackboard and homogeneous fan-out | Project state with parallel batch scheduling. Claim-based dispatch stays optional |
| M3 pipeline | Fixed sequence of stages |
| M4 two-level fan-out | At most two levels, with no subordinate Lead hierarchy |
| M5 debate | **Excluded from runtime selection.** Available for offline or human review only |
| M6 human | Escalate to a person |

### D6 Context packages and the Context Broker

- Include the task objective, acceptance criteria, relevant artifacts, memory cards, recent events and **decisions, assumptions, forbidden and upstreamDiffRef**.
- Allow controlled forks for explicitly listed, tightly coupled subtasks. They may inherit decisions and constraints. Full traces remain private.
- Measure **handoff information loss** by checking the completeness of criteria, evidence and artifacts.

### D7 Explanations and audit links

- Record a decisionId for each choice and link it to the runId, trace and evaluation result.
- These links distinguish model, tool and orchestration failures.
- Treat divergence between the selected mode and execution as a defect. The scheduler follows the decision object.

### D8 Read-only blackboard projections

- The project domain owns state. Board, graph, timeline and list are read-only views of that source.
- Cards expose commands for pausing, cancelling, rerunning, approving and asking follow-up questions. Make commands idempotent and audit the actor.
- **An execution unit cannot answer another unit’s approval request.** Mark stale or degraded projections visibly.
- Do not offer direct state editing.

### D9 Evidence for topology changes

- Require **internal pass^k A/B evidence** before making M2 or any higher topology a default.
- Retain M0/M1 without this evidence. Audit the task set, control and results in the project domain.

### D10 Run identity and capabilities

- Give each Run a revocable identity and declare its role, allowlisted tools, dispatcher and approver. Attribute audits to this identity alone.
- Use local role IDs on a single device. Leave room for A2A without requiring an enterprise identity provider.

## Alternatives considered

| Alternative | Reason for rejection |
|---|---|
| Model-only topology selection | The review found no product or research evidence supporting topology scores. Rules cover most cases |
| Fixed blackboard or fixed orchestration | Excessive coordination on small tasks and insufficient coordination on large tasks |
| Claim-based blackboard by default | No evidence for a product default. Restrict it to homogeneous P2 fan-out batches |
| Free-form multi-agent execution or runtime debate | Roughly 15 times the usage, frequent coordination failures and evidence that debate can overturn correct answers |
| Auctions or contract nets | Local single-user operation has no market. Magentic Marketplace reported a 10–30× first-proposal bias |
| General agent OS kernel | Academic prototypes lacked production validation. DSH already supplies loop, tool and Session interfaces |

## Consequences and risks

- Benefits. Large projects depend less on Lead context. Work can proceed in parallel with explainable decisions. Small tasks stay simple.
- Cost. Maintain the coordination policy, audits, ledger and context packages. Test the mode and scheduler contract.
- Risks. Use D9, incorrect escalation rates and human overrides to address misclassification. Apply hysteresis to prevent oscillation. Keep rule selection within milliseconds, archive or delete old blackboard data and reconcile the ledger daily.

## Revisit conditions

- Return to fixed orchestration if measured routing accuracy falls below 60% or incorrect escalation exceeds 20%.
- Keep M0/M1 as defaults if M2/M4 show no significant pass^k improvement over M1.
- Context assembly consumes more than 5% of task duration.
- A stronger standardized collaboration protocol, such as A2A, becomes directly reusable.
