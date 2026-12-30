# ADR-0005 Memory weights and forgetting

English | [中文](ADR-0005-memory-weight-forgetting.zh.md)

- Status **Accepted**. On 2026-11-07 the user confirmed conservative defaults, observation in shadow mode and a small calibration before the P1 exit.
- Decision maker User | Recorded by Lead | Basis [.ome/design/memory.md](../../.ome/design/memory.md), [.ome/research/04-memory-landscape.md](../../.ome/research/04-memory-landscape.md) and [.ome/research/06-repo-seams.md](../../.ome/research/06-repo-seams.md).
- Related decisions ADR-0003 (project isolation) and ADR-0004 (model gateway).

## Background

The user requested layered memory. Models read abstractions supported by original evidence. Tags and weights control retention and forgetting. Items the user explicitly wants retained have weight 1. Other weights decline with time and affect retention duration. The design needs a weight formula and a decay mechanism.

The review found that Lalamove and Tencent independently implemented layered abstraction and evidence. It identified two families of explicit forgetting rules, MemoryBank (`R = e^(−t/S)`, recall adds one to S) and Generative Agents (three-factor ranking with `0.995^hours`). The reviewed systems lacked a complete tag-to-policy rules engine and first-class pinning.

## Decisions

### D1 Five levels and retrieval rules

L0 stores evidence such as source text, tool output, files and diffs without judgment. L1 captures episodes through Session, step and task summaries. L2 holds versioned, replaceable facts. L3 covers concepts such as preferences, experience, lessons and patterns to avoid. L4 describes the project and user.

- By default inject L4 summaries and relevant L3 cards within 15% of the context budget. Include matching L2 facts with evidence IDs. Retrieve L0 and L1 only through `memory.evidence(id)`.
- Include update time, confidence and source with every injected item. Record `memory/recalled` so that the log accounts for model-visible content.

### D2 Tags determine policy

Tag dimensions are `type`, `source`, `scope`, `stability`, `sensitivity` and `topic[]`.

- The policy table defines initial importance and lifetime, storage level, injection priority, deletion requirements and approval requirements. See [memory.md §§3–4](../../.ome/design/memory.md).
- Reject a new tag on write until it has an associated policy.

### D3 Weight and decay

```text
w(t) = I ， exp(−Δt / S)            pin 至 w ≡ 1，不衰减
I = clamp(type_base × source_mult × confidence)
S = S0 ， (1 + ρ ， n_use) ， conflict_penalty
T_retain = S ， ln(I / θ_archive)
```

- The equivalent half-life form is `w = w0 × 2^(−Δdays/H)`, with `H = S × ln2`.
- Reinforce only after effective use. The task passes with the injected memory, a cited artifact is accepted, or the user explicitly confirms the item. Multiply S by 0.25 on replacement and mark the item `superseded`.
- Weight primarily affects ranking and secondarily affects retention. Thresholds and TTL determine deletion. A low weight alone does not trigger immediate deletion.

### D4 Conservative defaults

| Parameter | Default |
|---|---|
| `w_floor` | 0.02 |
| `θ_inject` / `θ_warm` / `θ_archive` / `θ_purge` | 0.15 / 0.35 / 0.06 / 0.02 |
| `θ_review` | 0.5 |
| `ρ` | 0.3 |
| `conflict_penalty` | 0.25 |
| `S0` (days) | constraint/decision/anti_pattern 365, preference/procedure 180, fact 60, entity 90, event 30, intention until its deadline, scratch 3 |
| Memory injection budget | 15% of context |

Prefer forgetting when extraction is inexpensive and obsolete facts could mislead the model. Give constraints and decisions longer lifetimes and consider them for pinning.

### D5 Three paths for removal and privacy

- Soft forgetting. Below `θ_archive`, remove the item from default injection and primary retrieval.
- Archiving. Retain a low-weight index entry when evidence exists but has gone unused for a long time.
- Hard deletion. On a user or privacy request, remove the primary record, derived indexes, embeddings, caches and direct references in summaries. Tests must show that the same query cannot retrieve it within 60 seconds. Retain a content-free deletion audit.

### D6 Storage and injection points

- Use a separate non-Session `memory` domain in `ctx.storageDomain`. Preserve the Session JSONL format.
- Keep L0 evidence in the memory domain or spill storage so compaction via `replace` cannot hide the only usable source.
- After `next()` in `agent/pre-step`, append a `UserMessage` with its source to `decision.messages`, following `packages/context/agent-instructions`. The alternative is `ctx.systemPrompt.context()`.
- Additional audit events are off by default. When needed, mark them `ignorable: true`, regenerate the persistence catalog and record the type change.

### D7 Shadow mode and calibration

- Observe for at least one week before launch. Record results without injection, compare with and without memory, then enable injection.
- Before exiting P1, calibrate only `θ_inject`, `S0(fact/preference)` and `ρ`. Use coordinate descent over 12–15 settings with 30 tasks repeated three times.
- Optimize `J = task pass rate − 0.3 × memory token share − 0.2 × stale fact injection rate`. Require 100% deletion completeness and Recall@8 of at least 80%.
- Version the parameters, support rollback and reserve 10 held-out tasks to guard against overfitting.

## Alternatives considered

| Alternative | Reason for rejection |
|---|---|
| Use Mem0 or Letta as the memory system | Write and tag policies are central to the product. The review found a 45-point gap between vendor and independent results |
| Flat vector store and similarity search | Poor support for versions, decay and evidence chains creates a high risk of stale results |
| File-only memory like CLAUDE.md | Limited scale, weights and deletion semantics. Files can still supplement the L4 index |
| Graph database as the primary v0.1 store | Independent tests have yet to establish its benefits. Operations and migration are expensive. Start with entity and relation tables |

## Consequences and risks

- Benefits. Cross-Session continuity, traceable evidence, deletion and controlled usage. Tag policies support differentiated behavior.
- Cost. Asynchronous writes and consolidation during idle periods, parameter calibration and consistency across storage and indexes.
- Risks. Constrain extraction with evidence, confidence scores and user corrections. Use held-out tasks and shadow mode to detect overfitting. Verify cascading deletion and keep audit metadata.

## Revisit conditions

- Internal evaluation finds no improvement in task pass rates. Return to an index file and on-demand retrieval.
- Reproducible independent comparisons show a significantly better existing solution.
- Privacy rules permit local storage but prohibit derived embeddings, requiring keyword-only search.
