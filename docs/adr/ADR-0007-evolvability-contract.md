# ADR-0007 Evolvability contract

English | [中文](ADR-0007-evolvability-contract.zh.md)

- Status **Accepted**. On 2026-11-07 the user required ongoing upgrades, including external agents such as Codex, remote and GUI operations of the kind offered by Claude, and changes to the architecture.
- Decision maker User | Recorded by Lead | Basis [extensibility.md](../../.ome/design/extensibility.md), [DESIGN](../../.ome/DESIGN.md), [06-repo-seams](../../.ome/research/06-repo-seams.md), [08-agent-architecture-frontier](../../.ome/research/08-agent-architecture-frontier.md)
- Related decisions ADR-0001 through ADR-0006

## Background

A personal agent must support changes throughout its lifetime. Planned additions include external agents such as Codex, remote and GUI operations, and replacements for models, memory storage, coordination topologies and views. Putting product rules or protocols into the agent loop or tying the UI to a particular event stream would make every upgrade depend on kernel changes.

## Decision

### E1 Freeze the kernel and implement capabilities as plugins

- The kernel retains the Agent loop, Session events, tool execution contract and context assembly hooks.
- Memory, projects, collaboration policy, the model gateway, sandbox and interactive views are **plugins**. Registration is an effect. Each plugin can load and unload independently.
- Keep product rules outside the agent loop. Introduce capabilities through plugins or providers without changing loop semantics.

### E2 Define four levels of contracts

| Level | Contents | Stability |
|---|---|---|
| L0 Kernel contracts | SessionEvent, tool execute and hooks such as agent/pre-step | **Frozen**. Changes require an ADR and a compatible reader. |
| L1 Product services | Memory, Project, Coordination, Context, Gateway | **Versioned** with semantic versions and capability declarations. |
| L2 Adapters | Models, tools, sandboxes, storage and memory backends | **Replaceable**. Several providers can implement one seam. |
| L3 Edge | MCP, A2A, Codex CLI, Web, desktop and mobile UIs, remote control transport | **Replaceable** protocol and view adapters. |

### E3 Keep protocols at the edge

- MCP, A2A, OpenAI-compatible services and Codex CLI use **adapters**. Their protocols stay out of kernel data structures.
- Each integration declares its version and capabilities. The core selects from those declarations and disallows silent downgrades.

### E4 Support state migration and export

- Keep DSH V4 Session events. Use declaration merging and the `ignorable` rules for new events to preserve compatibility with older readers.
- Version project and memory stores through `defineDomain` and migration functions. Provide a dry run and a rollback procedure.
- Version import and export formats. An export must support index reconstruction without requiring a particular storage backend.

### E5 Allow topology and strategy replacement

- Coordination uses a **strategy provider** and a mode registry. Adding M7 or another topology requires registering a provider without changing the scheduler.
- The Broker policy assembles context packages. A deployment can replace the compression algorithm or retriever.
- Store memory levels and tag policies as data. Extend types and subtypes through the tag registry without changing fixed enumerations.

### E6 Feature flags, shadow operation and rollback

- Leave a new capability off by default. For major changes such as a memory backend, model or topology, compare results in shadow mode or through dual writes first.
- Start with a flag, then observe in shadow mode, enable for selected projects, and finally make the change the default.
- Keep the previous provider configuration and a data snapshot. Back up before an irreversible migration.

### E7 Require evidence for upgrades

- Each seam has a **contract test** that swaps providers.
- Architecture changes use **recorded Session replay** and pass^k A/B comparisons. Topology changes follow ADR-0006 D9.
- Migration tests upgrade old data and check that reads and writes agree.
- Keep upgrades off the default path until the evidence is available.

### E8 Compatibility policy

- Use semantic versioning for L1 and L2. Announce deprecations one release cycle before breaking changes.
- Classify plugin APIs as stable or experimental. Experimental APIs carry no compatibility commitment.
- Preserve older data. Migrations produce a new file for each version and leave released generations intact.

### E9 Integrate external agents such as Codex

- Integrate Codex CLI and other agent SDKs as a **tool provider or subagent provider** through `execute(name, input)` or `SubagentProvider`.
- Keep external event models outside the kernel. Normalize outputs to `{summary, artifacts, evidence, failures}`.
- Apply the same budget, approval, write scope and audit requirements as for local Runs.

### E10 Keep remote and GUI control at the edge

- Remote control requires a Host service for authenticated pairing, a command channel and audit, plus a mobile or remote client. Leave the Agent core unchanged.
- GUI and computer use rely on a browser or desktop tool provider. They default to off and require project-specific authorization.
- Both reuse the existing approval, budget, event and audit services.

## Alternatives considered

| Alternative | Reason for rejection |
|---|---|
| Add each capability directly to the agent loop | Every upgrade would change the kernel and expand the regression scope. |
| Commit to one framework such as an Agent SDK | Switching frameworks would require a rewrite. This project already uses DSH plugins. |
| Put protocols into core data structures | Changes to MCP, A2A or Codex would tie the core to specific protocol versions. |
| Replace the architecture in a single refactor | The risk is high and rollback is impractical. Replace implementations incrementally at each seam. |
| Rely on written conventions alone | Contract tests and replay are necessary to preserve compatibility through upgrades. |

## Consequences and risks

- Adding Codex, remote or GUI control, models and topologies requires a provider or edge service. The kernel stays stable and regression tests can measure changes.
- The team maintains an extra contract layer, contract tests and some provider boilerplate.
- Prematurely freezing a contract can limit future work. Version L1 and offer experimental APIs. Use declarations and default combinations to constrain provider combinations. Limit the cost of shadow operation to important replacements.

## When to reconsider

- Two consecutive upgrades to a seam require changes to the kernel contract. Revisit the division of responsibilities.
- An external protocol becomes a stable de facto standard. Consider promoting the adapter to a first-class contract.
- Maintaining the tests costs more than the benefit. Consolidate seams and their tests.
