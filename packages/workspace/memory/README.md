---
description: "Project memory for Host maintainers. Save confirmed facts, inspect their sources, weigh and review them, consolidate them and remove them from a project."
kind: "package-reference"
---

# @deepseek-ai/dsh-memory

English | [中文](README.zh.md)

## Summary

Store facts that a project owner explicitly confirms. Search them in another conversation for the same project, trace each one to an excerpt and its original message, reinforce or review it under a configurable weight policy, and withdraw it without editing the conversation history. The Host provides `ctx.memory` over a dedicated storage domain. Owners can run a consolidation pass that proposes recoverable merge and archive actions, and can explicitly share one fact with another project without making similarity a sharing rule. Automatic context injection has a separate switch and still defaults to off.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Load the plugin with the [workspace registry](../workspace/README.md) and [storage domain](../../storage/storage-domain/README.md). Set `enabled` to allow reads and explicit writes. The default is off. With access disabled, the service still completes pending project erasure. Set `inject` separately to include matching summaries on owner turns; its default remains `false`. Missing context capacity suppresses injection. Set `shadow` to record content-free candidate observations on owner turns without adding memory to the model request; it defaults to `false` and is ignored while `inject` is enabled. Each observation stores only identifiers, time, rendered UTF-8 byte size and the advertised context window, never the request, summary or excerpt. Call `observeShadow` to write one record and `shadowObservations(project, owner, limit)` to list them newest first. The default search limit is eight matches, adjustable with `maxHits`. The default `maxContextBytes` is 2,048. A further cap limits the section to one UTF-8 byte per token in 15% of the advertised context.

With weights on, `observeShadow` samples the archive, injection and warm cutoffs on the same hits and budget. A comparison holds a policy digest, counts and byte totals alongside its observation. `shadowReport(project, owner)` includes all observations over seven Host calendar dates, even beyond the raw page limit. Old or unmatched policies contribute only to daily totals. The report omits project, Session and fact IDs. Pausing prevents access. Deleting the project removes both tables' records.

Call `remember` with a project, a summary, a kind and the confirmed source excerpt with its Session identity and sequence. Optional `source`, `stability` and `confidence` fields record the source identity and policy inputs without changing the default owner-confirmed path. The [Session controller](../../api/session-controller/README.md) binds the excerpt to the current owner message. Use `recall` to search, `get` for a fact by ID and `evidence` with the returned `evidence_id` for the approved excerpt and event handle. Use `pin` to change priority. Use `forget` to remove an active or archived fact and `receipts` to inspect removal times.

Weights use `I = clamp(type_base × source_multiplier × confidence)`, `S = min(maxStabilityDays, stabilityDays × stability_scale × (1 + reinforcement × uses))` and `w = max(floor, I × exp(−elapsedDays / S))`. Pinned facts have weight 1. `permanent` stability or `weights.decay=false` skips time decay, and an `ephemeral` stability can carry a time-to-live. Every table is configurable under `weights`: `types` (base and initial lifetime per kind), `sources`, `stabilities` (decay, scale and time-to-live), `defaultConfidence`, `defaultStability`, `reinforcement`, `maxStabilityDays`, `floor`, `decay`, `enabled` and `thresholds` (hot, warm, inject, archive, purge and review). `describe` and `weight` report derived values, tiers and staleness without writing. A low weight never deletes a fact, and explicit recall still returns it; only injection filters facts that are expired or below the injection threshold. Threshold ordering is validated at load.

Reinforcement accepts only `task_passed`, `artifact_accepted` and `user_confirmed`. `reinforce` increments uses, moves the last-used time and records a content-free event. `recordReview` records a `kept` or `reinforced` review and reschedules the fact; `reviews` lists review and reinforcement history. `reviewSchedule` returns upcoming and overdue entries computed from `lastUse + S × ln(1 / θ_review)`, and `dueReviews` returns only overdue entries. Set `reviews.enabled=false` to reject new reinforcement and reviews and return an empty schedule. Pinned and non-decaying facts are not scheduled.

`consolidate` runs only when the owner calls it and `consolidation.enabled` is true. It groups active facts by kind and normalized summary, then proposes a `merge` for duplicates and an `archive` for facts below the archive threshold or past an ephemeral deadline. Suggestions are persisted by `suggestions` and carry only identifiers and reasons. `applyConsolidation` archives duplicate or stale facts while retaining their summaries and evidence; `rollbackConsolidation` restores facts still archived by that suggestion, and `archivedFacts` lists those recoverable records. A forgotten fact is never resurrected by rollback. `forget` also accepts an archived fact. Set `consolidation.enabled=false` to disable new runs and apply or rollback actions; no background or idle timer runs automatically.

Project memory is isolated by default and semantic similarity never crosses projects. To share, the source owner calls `share(project, owner, factId, targetProject)`; the target must exist and not be paused, and repeating the same share returns the existing record. `unshare` accepts the source or target project owner, and `shares` lists explicit share records. `recall`, `get` and `evidence` in the target annotate shared results with an `origin` (source project, fact and share), and the injected context adds `source_project`. Pausing the source hides shared reads; unsharing, forgetting the fact or deleting either project removes the share. Set `sharing.enabled=false` to disable new shares and shared reads. Share management is exposed through the Host service; the current model tools do not offer sharing.

For a local project-history export, the Host passes the current project and primary Session to `exportFacts`. It returns the legacy portable projection of every active fact, ordered by ID, without search limits. Extended kinds map to the nearest portable kind (`anti_pattern` to `constraint`, `intention` to `decision`, `entity`, `event` and `scratch` to `fact`) and the portable source is always owner-confirmed `user_explicit`. Use `activeFacts` for the complete stored records including policy metadata. During a save, pin change, review, consolidation or removal the export reports `busy`. A disabled service, an unavailable owner or a mismatched source stops the export.

The owner can inspect a page of facts and change pinning or forget a fact against the displayed revision. Pausing a project blocks recall, injection, shadow observation, edits, review, consolidation, sharing and export across restarts. Resuming requires a fresh authorization for model use. A hidden legacy fact can be forgotten. Its text stays out of search results, model context and exports.

Run the isolated local evaluation with `pnpm exec tsx scripts/memory-isolation-eval.ts --out <report.json>`. It creates a temporary database, exercises Recall@8, stale injection, deletion completeness, injected token share, cross-project refusal, explicit share origins, the default-off injection switch and the content-free shadow switch, prints a JSON report and exits non-zero when a check fails.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The `memory` domain stays at version 1 and validates each fact and source together. The same durable write replaces the summary and excerpt with a deletion marker, keeping only the receipt identity, project and time. Reviews, consolidation suggestions, shares and shadow observations live in separate `reviews`, `suggestions`, `shares` and `observations` tables. Records written before these tables existed remain readable because every new fact field is optional and defaults come from the active weight policy. A malformed record blocks activation.

The disposable SQLite search index closes on every write and rebuilds on demand. Shared facts are projected into a separate disposable index keyed by the recipient project, and each result is joined back to its source fact and share. Project deletion drains admitted writes and removes facts, receipts, reviews, suggestions, both outgoing and incoming shares and shadow observations. Forgetting a fact removes its reviews, shares and pending suggestions in the same committed operation. Startup reconciles project deletion receipts across every memory table before serving queries. Applying and rolling back suggestions changes fact state through the domain write queue; rollback skips facts that were forgotten after they were archived.

Session messages, including earlier tool responses and admitted context, stay in their original logs. Forgetting prevents further recall. It does not erase a Session or its backups. The domain has no encrypted secret tier. Keep credentials out of summaries and excerpts. Automatic injection remains off until a separate week-long shadow observation is complete.

-----

<a id="further-exploration"></a>
## Further exploration

- [Source validation and records](src/schema.ts)
- [Weight, decay and review policy](src/weights.ts)
- [Project search](src/search.ts)
- [Isolated evaluation script](../../../scripts/memory-isolation-eval.ts)
- [Durability and policy checks](tests/advanced.spec.ts)

-----

<a id="model-experience"></a>
## Model Experience

### Recall and explicit updates

#### What the model sees

The model calls `memory_search` for summaries and source handles. The owner confirms changes proposed by `memory_write`, `memory_pin` or `memory_forget`. When automatic recall is explicitly enabled, the runtime context includes relevant non-stale summaries and evidence IDs, with `source_project` on facts shared from another project. Only a separate lookup returns the cited excerpt. Weights, review schedules and consolidation suggestions are Host-service data and do not add model input by themselves.

#### Token effect

Tool schemas, arguments, receipts and any admitted facts count toward request size. Search limits, the injection threshold and the context allowance bound the returned summaries; the isolated evaluation reports the injected section's approximate token share.

#### KV Cache effect

The registered tools affect the request header. A changed context contributes a new user message while earlier messages remain available for prefix reuse.

## Known Limitations and Deferred Work
<a id="known-limitations-and-deferred-work"></a>

- Literal and full-text queries can miss paraphrases. Records belong to a single project unless an owner explicitly shares them. Keep confidential material outside the memory store.
- The shadow mode can record candidate observations, but real usage and the required week-long shadow observation have not been collected; automatic injection remains default-off and no weight thresholds have been calibrated on real tasks.
- Consolidation is owner-triggered only; there is no idle or periodic background run. A suggestion covers one duplicate group or one archive candidate and does not synthesize higher-level concepts.
- The portable project-history format accepts only the five legacy kinds and owner-confirmed source. Extended kinds are mapped in `exportFacts`; use `activeFacts` for lossless policy metadata. Extending the portable format needs a coordinated workspace change.
- Review and consolidation records are content-free by design. Selected weight parameters and any future calibration report still need a dedicated task distribution.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Run the focused checks with `pnpm exec vitest run packages/workspace/memory/tests` and the isolated evaluation with `pnpm exec tsx scripts/memory-isolation-eval.ts`. Automatic injection is deliberately not enabled by these commands.

</details>
