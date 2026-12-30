# ADR-0009 Event-driven runtime and Watchdog

English | [中文](ADR-0009-event-driven-runtime.zh.md)

- Status **Accepted**. On 2026-11-07 the user requested a workflow and project runtime where an issue could lead to an agent making a fix, testing it and sending the change for delivery.
- Decision maker User | Recorded by Lead | Basis [runtime.md](../../.ome/design/runtime.md), the user’s analysis of six Super-agent characteristics and [extensibility.md](../../.ome/design/extensibility.md)
- Related decisions ADR-0006 (collaboration), ADR-0007 (evolvability), ADR-0008 (lifecycle)

## Background

The user supplied an analysis of DeepSeek Super-agent covering Router and Worker layers, event delivery, direct subscriptions, full-duplex communication, separate storage and execution, and a Watchdog. The product should respond to project events and handle fixes, tests and authorized pushes.

## Decision

### D1 Trigger service

- Sources include project events, instant messages, GitHub issues, pull requests and comments, CI failures, schedules and webhooks.
- Filter by allowlist, signature, deduplication and rate limits. Use a model to decide whether to act, identify the project and set priority. The Router dispatches the task, a Run executes it, and the system records the result.
- Attach a budget, approval policy and audit to each trigger. Treat sources as untrusted by default.

### D2 Router and Worker layers

- The Router uses rules and a lightweight model for triage, ownership, dispatch and subscription management. Delegate expensive work to Workers.
- A Worker runs a task through a Run or Subagent using a strong model.
- The Router turns events into tasks. Coordination policy chooses the topology for a task.

### D3 Subscriptions and direct delivery

- A Worker can subscribe to later events for the same pull request, topic or failure.
- Deliver related events directly to the Worker to avoid repeating Router decisions.
- Subscriptions have expiry and exit conditions. Approval, budget and write scope still apply.

### D4 Full-duplex communication

- A Run executes asynchronously while the foreground conversation remains available. Users can interject, pause, cancel or add requirements.
- The inbox collects matters that need a person. Long tasks can resume from checkpoints.

### D5 Watchdog

- In P1 an in-process guard plugin checks heartbeats, loops, stalled progress and approaching budget limits.
- The P1.5 design calls for a separate watchdog service that can observe a failure of the monitored process itself.
- A Watchdog may pause, escalate or alert. Approval and acceptance remain separate. A model assesses possible drift against the Brief and acceptance criteria.

### D6 Separate storage and execution (reserved)

- The design combines cloud Session, memory and project state with local or remote executor adapters over RPC or WebSocket.
- Keep keys at the executor, encrypt transport, support device pairing and revocation, and leave this capability off by default.
- Evaluate it in P2. P1 reserves an adapter interface under ADR-0007 and can proceed independently.

### D7 Security boundaries

- Treat external triggers as untrusted. Reject unsigned sources and sources outside the allowlist.
- An automatic push sends data externally. Require approval or explicit project authorization.
- Apply the same write scopes, budgets and test requirements to automated fixes.

## Alternatives considered

| Alternative | Reason for rejection |
|---|---|
| Allow only manual triggers | The system could not react to pull requests, CI or group messages independently. |
| Send triggers directly to a strong model | This raises costs and false activations. Require filtering and triage first. |
| Use a strong model in the Router | Frequent triage would be expensive. A lightweight model is sufficient. |
| Implement separate storage and execution immediately | P1 has no need for that complexity. Reserve an adapter first. |
| Let the Watchdog change task state directly | Excess authority can disrupt work. Limit actions to pausing, escalating and alerting. |

## Consequences and risks

- The system can act on events, keep the conversation available during long tasks and detect drift automatically.
- Triggers and subscriptions require governance. Watchdog alerts can be wrong. A remote runtime adds security concerns.
- Use rate limits and deduplication to handle floods. Apply budgets and approvals to limit the cost of false activations. Require approvals and allowlists for automatic pushes.
