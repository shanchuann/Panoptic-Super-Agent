# ADR-0001 Six architecture decisions for the v0.1 super agent

English | [中文](ADR-0001-harness-architecture.zh.md)

- Status **Accepted**. On 2026-11-07 the user agreed to proceed and revised D4 to require local isolation for the first release.
- Date 2026-11-05 | Decision maker Lead | Basis `.ome/research/00-synthesis.md` (D1–D6).
- Context. P0 research for a new product examined production systems, costs and failure modes in 2026. These six decisions would become expensive to reverse.

## D1 A single agent loop with controlled subagents

- Decision. Use one agent loop in v0.1. Subagents may return summaries only. They do not share context or write files concurrently.
- Alternatives. Free-form multi-agent systems such as AutoGen or Crew, or explicit task graphs using LangGraph nodes and edges.
- Rationale. Research at the time estimated that multi-agent systems consumed about 15 times as many tokens as chat (F-10). MAST observed failure rates of 41%–86.7% across seven open-source systems, concentrated in system design and coordination (F-07). Anthropic’s experimental agent teams were off by default.
- Cost. Long tasks depend on compaction and external files. Parallel execution cannot shorten them.
- Revisit when single-agent completion on held-out tasks plateaus below 30% and the tasks can be divided into independent parallel units.

## D2 Append-only events and separate views

- Decision. Keep task state in an external event log (Event schema v1, SPEC §4). Compaction produces views and preserves all events.
- Alternatives. Store message history directly or use a framework checkpointer such as LangGraph’s.
- Rationale. The Managed Agents Session log lives outside the harness and supports replay after a crash (F-04). Compaction is irreversible and cannot serve as the only store.
- Cost. The team owns the event schema, replay and migration. Storage grows.
- Revisit when a mature, framework-independent event standard is available.

## D3 MCP 2026-07-28 externally and execute() adapters internally

- Decision. Route tools through `execute(name,input)=>string` and adapt MCP servers to it. Discover tools on demand as in Tool Search. Leave full tool descriptions out of the default request.
- Alternatives. Custom function calling or a framework’s tool abstraction.
- Rationale. The review identified MCP as the de facto standard with roughly 53,000 servers and a stateless revision dated 2026-07-28 (F-05). Injecting 50 or more tools required about 72K tokens (F-06).
- Cost. Adapters need maintenance. The review found defects in 30%–82% of implementations, calling for allowlists and approvals.
- Revisit after a breaking MCP release or a shift to A2A.

## D4 Sandboxed execution with filesystem and network isolation

- Original decision. Run code in a cloud sandbox by default. Deny network access except to allowlisted destinations. Keep model and cloud credentials on the Host and have its proxy supply them.
- User revision on 2026-11-07. **Use local isolation in the first release.** Apply OS-level filesystem and network restrictions, such as those of Anthropic’s sandbox-runtime, to confine execution to the workspace and allowlist. Reassess cloud sandboxing before launch. Unconfined local execution is excluded. This keeps the first release free of external execution costs. Local isolation offers less protection against targeted attacks, so the team must reassess threats before release.
- Alternatives. Direct local execution or self-hosted Firecracker or gVisor.
- Rationale. The team judged custom isolation too costly and operationally risky. Its review cited a Codex escape in August 2026 and Anthropic’s finding that file and network isolation must work together.
- Cost. Local isolation adds overhead, cloud sandboxing adds cold starts and offline operation is constrained.
- Revisit if local escape risk becomes unacceptable or the cost of cloud sandboxing falls substantially.

## D5 A file workspace, artifacts and trace replay

- Decision. Store artifacts in the filesystem with versions, previews and checksums. Link each artifact to the event that created it. Replay traces in order.
- Alternatives. Return chat text only or keep documents exclusively in the cloud.
- Rationale. Delivering a finished work product defines the super agent. Traces are the sole source of evaluation and debugging data.
- Cost. The team must define the artifact lifecycle and cleanup policy.
- Revisit conditions. None. Delivery is part of the product definition.

## D6 Five metrics, 20–30 reference tasks and pass^3

- Decision. Gate release on task success, pass^3, human takeover rate and P95 duration by task length. Do not meter costs. Use public leaderboards for external communication only.
- Alternatives. Rely on public benchmarks alone or on subjective human judgment alone.
- Rationale. The review found saturation and limited comparability across benchmarks (F-09). It recorded 92% on GAIA at human parity, 23.3% on SWE-bench Pro and 20.6% on OSWorld 2.0, with all scores zero beyond 163 minutes.
- Cost. The evaluation set needs maintenance. Pass^3 triples evaluation time.
- Revisit when real user traffic allows staged rollout metrics to replace manual criteria gradually.
