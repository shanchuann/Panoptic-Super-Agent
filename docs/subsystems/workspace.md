# Workspaces

English | [中文](workspace.zh.md)

A workspace is the persistent record of a directory the user works in: a stable id over a canonical path, a display title, and the ordered account of sessions that belong to it. The [registry](../../packages/workspace/workspace) provides `ctx.workspaceRegistry` to the Host. The optional [project memory service](../../packages/workspace/memory/README.md) uses this registry to scope retrieval and recover deletion. It stores its records through the [storage domain form](storage.md) and validates session membership against [`SessionHeader.cwd`](persistence.md#sessionheader--metadata-beside-the-log), so `storageDomain` and `sessionPersistence` are mandatory startup dependencies: an unavailable persistence peer leaves the plugin pending rather than being mistaken for an empty history. Design record: [domain KV storage Agent Note](../../.agents/notes/proposed/architecture/2026-07-24-domain-kv-storage-and-workspace.md); bootstrap and GUI ordering: [Workspace UI product-flow Agent Note](../../.agents/notes/archived/feature/2026-07-25-workspace-ui-product-flow.md).

Source: [`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

## Identity

```ts type-equiv
/**
 * Identifies one workspace record. A generated uuid, never the path: path
 * normalization rewrites paths, and a reference anchor must stay stable.
 */
type WorkspaceId = Branded<'WorkspaceId'>
```

`WorkspaceId` is a [branded id](core.md#branded-ids). Path identity is separate: `realpathNormalize` (`fs.realpath`; trailing slashes, `..`, and symlinks resolved) is the one uniqueness canon — workspace paths are stored canonicalized, uniqueness is string equality of canonical paths (a symlink to an owned directory collides), and attach-time session cwd checks go through the same canon.

## The workspace entity

Consumers see only the `Workspace` interface; the implementation stays package-private.

```ts type-equiv
/**
 * One workspace: a stable id over an existing directory, a display title, and
 * an ordered candidate account of sessions. Membership validates header cwd
 * against the workspace path, but preserves an existing account when its
 * fully qualified cwd is missing. Consumers only see this interface; the
 * implementation stays private.
 */
interface Workspace {
  /** Stable record id (generated uuid). */
  readonly id: WorkspaceId

  /**
   * Canonical directory path: the `fs.realpath` of the path given at create
   * time (trailing slashes, `..`, and symlinks all resolved). Never rewritten
   * afterwards, even when the directory disappears (see {@link status}).
   */
  readonly path: string

  /** Display title. Defaults to the final path segment, or a filesystem root's own spelling; duplicates are allowed. */
  readonly title: string

  /** ISO-8601 creation instant, stamped at create and never rewritten. */
  readonly createdAt: string

  /** ISO-8601 instant of the last durable mutation (create counts as one). */
  readonly updatedAt: string

  /**
   * Header-validated sessions in manually owned order: a new session is
   * prepended at attach, explicit reordering goes through
   * `insertSessionBefore`, and activity never reorders. The durable candidate
   * account is filtered synchronously: missing headers, invalid cwd values,
   * and canonical cwd mismatches are never returned. A fully qualified cwd
   * whose realpath or directory stat fails with ENOENT preserves an existing
   * candidate, including a dangling symlink; other filesystem failures do not.
   * A subsequent mutation prunes filtered candidates, not missing-directory
   * candidates. This does not admit new sessions or recreate directories.
   */
  readonly sessionIds: readonly SessionId[]

  /**
   * Replace the display title durably.
   * @param title - New title; any string, duplicates across workspaces allowed.
   * @returns resolution after durability.
   */
  setTitle(title: string): Promise<void>

  /**
   * Prepend a session to this workspace's candidate account. An already
   * accounted id resolves without writing, aside from the durable
   * filtered-candidate prune every accepted mutation performs. A new id's
   * live or persisted
   * header cwd must resolve to an existing directory equal to {@link path};
   * unknown ids, missing or invalid cwd values, and mismatches reject without
   * writing.
   * @param sessionId - The session to record.
   * @returns resolution after durability.
   */
  attachSession(sessionId: SessionId): Promise<void>

  /**
   * Move an accounted session within the manual order, DOM-insertBefore-like:
   * with an anchor the session lands before it, without one it appends to the
   * end. Only the moved id changes position. A session or anchor absent from
   * the account rejects without writing; a move to the current position
   * resolves without writing, aside from the durable filtered-candidate
   * prune every accepted mutation performs; decided on the domain write
   * chain.
   * @param sessionId - The accounted session to move.
   * @param beforeSessionId - Accounted anchor to insert before; omitted appends.
   * @returns resolution after durability.
   */
  insertSessionBefore(sessionId: SessionId, beforeSessionId?: SessionId): Promise<void>

  /**
   * Remove a session from this workspace's account. Idempotent: an id not on
   * the account resolves without writing, aside from the durable
   * filtered-candidate prune every accepted mutation performs; decided on
   * the domain write chain like attach. Never touches the session's own stored log.
   * @param sessionId - The session to remove.
   * @returns resolution after durability.
   */
  detachSession(sessionId: SessionId): Promise<void>

  /**
   * Live directory check, uncached: whether {@link path} currently exists and
   * is a directory. A missing directory never mutates the record — the
   * directory may only be temporarily moved.
   * @returns `'ok'` when the directory exists, `'missing-dir'` otherwise.
   */
  status(): Promise<'ok' | 'missing-dir'>
}
```

Ownership truth is the record's ordered `sessionIds`, never derived from session cwd. Membership validates the recorded header cwd against the workspace path; an existing candidate remains owned when its fully qualified cwd fails resolution or directory stat with `ENOENT`. This preserves missing-directory and dangling-symlink accounts without admitting new sessions. Failed writes reject (`insertSessionBefore` account errors as `WorkspaceMoveInvalidError`, storage failures as plain errors); every accepted mutation stamps `updatedAt` and durably prunes candidates that no longer pass the membership check.

## The registry: `ctx.workspaceRegistry`

`WorkspaceRegistry` ([signatures](#ctxworkspaceregistry--workspaceregistry)) owns registration and resolution. `create(path, title?)` requires a fully qualified path, canonicalizes it, rejects a nonexistent path (the original `ENOENT`) or a non-directory, returns the existing entity unchanged when the canonical path is already owned, and otherwise creates a record with `title ?? defaultWorkspaceTitle(path)` prepended to the durable registry order (different canonical paths may share a display title, and a path with no final segment uses its root spelling). `get(id)` and the ordered `list()` are synchronous cache reads; `resolveByPath(path)` applies the same fully qualified realpath canon without creating. `delete(id)` removes only the registration, order entry, and session account — the directory, user files, live sessions, and persisted logs are never touched, so those sessions become Ungrouped ([reference](../../packages/workspace/workspace/README.md)); unknown ids return `false`. Create and delete persist a pending-mutation marker before their two writes (record + order) can diverge; startup resolves exactly the marked mutation — by deleting the marked table row, which completes an interrupted delete and rolls back an interrupted create (the registration is re-creatable, so rollback is the safe direction) — and an unmarked order/table mismatch fails loud as corruption.

Sessions get their cwd at create time from whoever creates them, not from this registry — the API gateway resolves a new session's cwd from the chosen workspace's `path` (falling back to an explicit or default cwd), creates the session so the cwd lands in its immutable [`SessionHeader`](persistence.md#sessionheader--metadata-beside-the-log), then calls `attachSession`, which re-validates that stored header cwd against the workspace path. On the first successful start, the registry bootstraps history from persisted headers alone (`id`, `cwd`, `createdAt` — never event bodies), grouping sessions with a valid canonical cwd into per-directory workspaces, newest first; the initialized marker is written last so an interrupted bootstrap resumes safely. The bootstrap is one-time: cwd-less legacy sessions stay Ungrouped, and sessions created afterwards join a workspace only through `attachSession`.

## Default Workspace initialization

The controller's `initializeDefault` takes no request: it owns the fixed `default-workspace` directory name, resolves the Documents location, and asks the registry to initialize once. The registry accepts a directory resolver, derives the initial title from the requested directory's final segment rather than the canonical one, and commits the registration with its durable identity. No language reaches the Host — browser consumers label a Workspace still carrying that automatic title through the controller's `workspaceDisplayTitle`, so only the on-screen name follows the reader's language. [First-use behavior and configuration](../../packages/api/workspace-controller/README.md#first-use-workspace) describe reuse and failure handling.

## Session pinning

The controller's [transport types](../../packages/api/workspace-controller/src/types.ts) define `WorkspacePinSessionRequest` and `WorkspaceUnpinSessionRequest`, each carrying one `sessionId`. Both operations return `WorkspacePinValue`: the complete `pinnedSessionIds` array of Session ids, most recently pinned first. Pinning requires a known, unarchived Session; unpinning an id that is not pinned succeeds without changing the set. Archiving removes the Session's pin in the same durable write, and unarchiving does not restore it.

## Archive admission

Archiving is a registry-global durable set, and the registry refuses to hide running work behind it. The rule is a capability seam over two Host events the package declares and dispatches ([events](#workspace-events)): `workspace/session-activity` (waterfall) asks the composed providers what still runs for a Session, and `workspace/session-stop` (parallel) asks them to stop it. Each provider registers on the root like any listener, so the package knows no agent, job, or schedule vocabulary; the families are keys of a merge-extensible map.

```ts type-equiv
/**
 * Activity families a `workspace/session-activity` listener may report. This
 * package declares none: each provider merges its own key from a module both
 * its Host and Client faces import, so a consumer that renders the families
 * sees exactly the keys its program compiled and falls through to a generic
 * description for any other. The shipped providers merge `turn` (the Agent
 * registry), `job` (the job registry seam), `subagent` (the Subagent
 * runtime), and `schedule` (the Schedule plugin).
 */
interface SessionActivityKindMap {}
```

`SessionActivityKind` is `keyof SessionActivityKindMap`, so a program that compiled no provider sees no key at all. The shipped keys live in client-importable type modules: `turn` in the Agent registry's `types.ts`, `job` in the job registry seam's `view.ts`, `subagent` in the Subagent runtime's `control-types.ts`, `schedule` in the Schedule plugin's `types.ts`; a consumer that renders the families imports those modules for its cases and keeps a generic line for any other key. A provider answers the waterfall by prepending its `SessionActivity` entries to the result of `next()`; the registry's innermost callback returns an empty list, so a composition without providers archives freely.

```ts type-equiv
/**
 * One reason a session counts as active for archive admission. Families with
 * per-item identity list their items so a caller can name what must stop.
 */
interface SessionActivity {
  readonly kind: SessionActivityKind
  /** Active items of the family; absent for a family without per-item identity (`turn`). */
  readonly items?: readonly SessionActivityItem[]
}
```

`SessionActivityItem` carries the family-specific `id` (a session, job, or schedule id) and an optional display `label`. `archiveSession(sessionId)` asks the waterfall once, after the existence check, and rejects a non-empty answer with `WorkspaceActiveSessionError` (`sessionId`, `activity`) without writing; the controller maps it to the `workspace/session-active` error, whose details carry the same two fields. `archiveSession(sessionId, { stopActivity: true })` — the `ArchiveSessionOptions` field the transport request exposes as `stopActivity` — skips the check, writes the archive, then dispatches `workspace/session-stop`; a rejecting provider is logged and the archive stays, and the stopped work is never awaited to settlement. An already archived id neither asks nor stops. The shipped providers, what they stop, and the `agent/pre-step` gate that keeps an archived Session from running a model step are documented with the [registry package](../../packages/workspace/workspace/README.md#api-behavior); the decision record is the [archive-stops-running-work Agent Note](../../.agents/notes/implemented/feature/2026-09-21-archive-stops-running-session-work.md).

<a id="project-graph"></a>
## Project graph

The Web UI labels this view **Graph**. `WorkspaceProjectGraph` is the owner-only read projection returned by `workspaceController.projectGraph`. It carries the current plan revision and source event sequence when a plan exists, the goal and constraints, tasks with acceptance criteria and evidence references, current decisions, and pending operations. Reading the graph leaves the project conversation and workspace records untouched. [Type definition](../../packages/api/workspace-controller/src/types.ts).

## Consumers

[`dsh-workspace-controller`](../../packages/api/workspace-controller) serves workspace CRUD to GUI clients over `ctx.workspaceRegistry`, and [`dsh-session-controller`](../../packages/api/session-controller) performs the create-session-then-attach flow above. [dsh-agent-instructions](../../packages/context/agent-instructions) is **not** a consumer despite the name: it discovers AGENTS.md-style instruction files under an agent's own cwd and never touches `ctx.workspaceRegistry` — the shared word refers to the user's working directory, not to this registry's entities.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxdirectorypicker--directorypicker-abstract-seam"></a>

### `ctx.directoryPicker` — `DirectoryPicker` (abstract seam)

Abstract directory-picking service. Subclass, implement `capability()`, and load the subclass as a plugin — it registers as `ctx.directoryPicker` (one implementation per context; loading a second throws, cordis' standard duplicate-service behavior). The capability object must be stable for the service lifetime: consumers may capture it across calls.

```ts cordis-catalog
/**
 * The backend's interaction capability.
 * @returns the discriminated capability consumers switch on.
 */
abstract capability(): DirectoryPickerCapability
```

Source: [`packages/host/directory-picker/src/index.ts`](../../packages/host/directory-picker/src/index.ts)

<a id="ctxdirectorypickercontroller--directorypickercontroller"></a>

### `ctx.directoryPickerController` — `DirectoryPickerController`

Host service backing the generated `ctx.remote.directoryPicker` namespace. The seam it exports is abstract and therefore never a Loader entry of its own, so this controller carries the wire verbs: one composed backend serves either the native chooser or the browse primitives, and a verb the composition cannot serve is refused rather than approximated.

```ts cordis-catalog
/**
 * Open the host's OS chooser for a Remote caller.
 * @param signal - caller lifetime; abort terminates the chooser.
 * @returns the chosen absolute path, or null when the operator cancels.
 */
@Remote('pick') async pick(signal: AbortSignal): Promise<string | null>

/**
 * List one directory level for a Remote caller's in-app browser.
 * @param path - absolute directory to list; absent lists the home directory.
 * @param signal - caller lifetime; abort stops the backend's scan instead of
 *   letting it outlive a disconnected caller.
 * @returns the level's listing with its ancestry.
 */
@Remote('list') async list(path: string | undefined, signal: AbortSignal): Promise<DirectoryListing>

/**
 * Create one child directory for a Remote caller's in-app browser.
 * @param path - absolute existing parent directory.
 * @param name - single non-blank path segment.
 * @returns the created directory's absolute path.
 */
@Remote('createDirectory') async createDirectory(path: string, name: string): Promise<string>
```

Source: [`packages/api/workspace-controller/src/directory-picker.ts`](../../packages/api/workspace-controller/src/directory-picker.ts)

<a id="ctxmemory--memoryservice"></a>

### `ctx.memory` — `MemoryService`

Project lifecycle and the domain write queue own all mutations.

```ts cordis-catalog
/**
 * Resolve a project-bound access revision. Pausing blocks reads immediately, including during the write.
 * @param project - Selected workspace.
 * @returns An opaque revision while this project accepts memory operations.
 */
activeRevision(project: WorkspaceId): string | undefined

/**
 * Pause or resume explicit use under the deployment policy. In-flight fact writes must settle first.
 * @param project - Selected workspace.
 * @param owner - Current primary Session.
 * @param revision - Choice last displayed to the owner.
 * @param paused - New choice.
 */
async setPaused(project: WorkspaceId, owner: SessionId, revision: string, paused: boolean): Promise<void>

/**
 * Read a bounded page of owner-confirmed facts or the paused state, without exposing deleted excerpts.
 * @param project - Selected workspace.
 * @param owner - Current primary Session.
 * @param start - Offset in stable identity order.
 * @returns A comparison token covering this view and the owner's current choice.
 */
inspect(project: WorkspaceId, owner: SessionId, start: number): MemoryPage

/**
 * Validate a proposed summary and quote before showing the confirmation.
 * @param summary - Proposed L2 fact.
 * @param quote - Exact supporting excerpt.
 * @returns Whether both fields are suitable for explicit storage.
 */
accepts(summary: string, quote: string): boolean

/**
 * Store one approved fact and its source together. The Host binds the excerpt to the saved owner message.
 * @param project - Workspace identity.
 * @param input - Approved source and fact.
 * @returns A detached fact without raw source text.
 */
async remember(project: WorkspaceId, input: MemoryInput): Promise<MemoryHit>

/**
 * Read every current, explicitly confirmed fact for one owner, independently of search limits.
 * Refuse while a write is pending so a removal cannot race an older snapshot.
 * @param project - The selected source project.
 * @param owner - Its current primary Session.
 * @returns Detached facts in stable identity order, including the approved source excerpts.
 */
exportFacts(project: WorkspaceId, owner: SessionId): LegacyMemoryFact[]

/**
 * Read every current active fact with all extended policy metadata for the owning project.
 * Refuse while a write is pending so a snapshot cannot race a removal.
 * @param project - The selected source project.
 * @param owner - Its current primary Session.
 * @returns Detached active facts in stable identity order.
 */
activeFacts(project: WorkspaceId, owner: SessionId): MemoryFact[]

/**
 * Search the specified project and facts explicitly shared into it. Every result names an L0 reference.
 * @param project - Host-resolved project.
 * @param query - Search terms, or empty to list current entries.
 * @returns Weighted hits (pinned first) with an origin marker on shared facts.
 */
recall(project: WorkspaceId, query: string): MemoryHit[]

/**
 * Resolve an exact fact without relying on its position in a search result.
 * @param project - Host-resolved project.
 * @param id - Requested fact.
 * @returns Current summary or undefined after deletion.
 */
get(project: WorkspaceId, id: MemoryId): MemoryHit | undefined

/**
 * Resolve a cited source without disclosing the rest of the original message.
 * @param project - Host-resolved project.
 * @param id - Evidence reference.
 * @returns The source excerpt and event handle when visible.
 */
evidence(project: WorkspaceId, id: EvidenceId): MemoryEvidence | undefined

/**
 * Compute one fact's current weight without changing it.
 * @param project - Host-resolved project.
 * @param id - Fact identity.
 * @param at - Evaluation time in epoch milliseconds.
 * @returns Current strength, including shared facts visible to the project.
 */
weight(project: WorkspaceId, id: MemoryId, at: number = Date.now()): number | undefined

/**
 * Describe importance, lifetime, tier, staleness and review timing for one fact.
 * @param project - Host-resolved project.
 * @param id - Fact identity.
 * @param at - Evaluation time in epoch milliseconds.
 * @returns Derived weight fields, or undefined when the fact is not visible.
 */
describe(project: WorkspaceId, id: MemoryId, at: number = Date.now()): (MemoryWeightView & { id: MemoryId }) | undefined

/**
 * Change priority without modifying the evidence.
 * @param project - Host-resolved project.
 * @param owner - Confirming primary Session.
 * @param id - Target fact.
 * @param pinned - Desired priority.
 */
async pin(project: WorkspaceId, owner: SessionId, id: MemoryId, pinned: boolean): Promise<void>

/**
 * Strengthen a fact after effective use and record the reinforcement event.
 * @param project - Host-resolved project.
 * @param owner - Confirming primary Session.
 * @param id - Target fact.
 * @param reason - Recognized effective-use event.
 * @returns The updated fact view.
 */
async reinforce(project: WorkspaceId, owner: SessionId, id: MemoryId, reason: ReinforcementReason = 'user_confirmed'): Promise<MemoryHit>

/**
 * Record an owner review outcome and reschedule the fact without recording a reinforcement unless requested.
 * @param project - Host-resolved project.
 * @param owner - Reviewing primary Session.
 * @param id - Target fact.
 * @param outcome - Keep the fact as-is or reinforce it.
 * @param reason - Effective-use reason required when reinforcing through a review.
 * @returns The stored content-free review record.
 */
async recordReview(project: WorkspaceId, owner: SessionId, id: MemoryId, outcome: ReviewOutcome = 'kept', reason: ReinforcementReason = 'user_confirmed'): Promise<MemoryReviewRecord>

/**
 * List upcoming and overdue reviews ordered by deadline.
 * @param project - Host-resolved project.
 * @param options - Evaluation time, due-only filter and bound.
 * @returns Review entries; empty when reviews are disabled or the project is unavailable.
 */
reviewSchedule(project: WorkspaceId, options: MemoryReviewScheduleOptions = {}): MemoryReview[]

/**
 * List only reviews whose deadlines have passed.
 * @param project - Host-resolved project.
 * @param at - Evaluation time in epoch milliseconds.
 * @returns Overdue review entries ordered by deadline.
 */
dueReviews(project: WorkspaceId, at: number = Date.now()): MemoryReview[]

/**
 * Read content-free review and reinforcement history.
 * @param project - Host-resolved project.
 * @param fact - Optional fact filter.
 * @returns Stored review records in chronological order.
 */
reviewsFor(project: WorkspaceId, fact?: MemoryId): MemoryReviewRecord[]

/**
 * List the review and reinforcement history for a project or one fact.
 * @param project - Host-resolved project.
 * @param fact - Optional fact filter.
 * @returns Stored review records in chronological order.
 */
reviews(project: WorkspaceId, fact?: MemoryId): MemoryReviewRecord[]

/**
 * Produce owner-reviewable merge and archive suggestions without changing facts unless requested.
 * @param project - Host-resolved project.
 * @param owner - Current primary Session.
 * @param options - Whether to apply the generated suggestions immediately.
 * @returns The run identity and persisted suggestions.
 */
async consolidate(project: WorkspaceId, owner: SessionId, options: ConsolidationOptions = {}): Promise<ConsolidationReport>

/**
 * List persisted consolidation suggestions.
 * @param project - Host-resolved project.
 * @param status - Optional status filter.
 * @returns Suggestions in persistence order.
 */
suggestionsFor(project: WorkspaceId, status?: SuggestionStatus): MemorySuggestionRecord[]

/**
 * List persisted consolidation suggestions for a project.
 * @param project - Host-resolved project.
 * @param status - Optional status filter.
 * @returns Suggestions in persistence order.
 */
suggestions(project: WorkspaceId, status?: SuggestionStatus): MemorySuggestionRecord[]

/**
 * Apply one pending suggestion. Merge archives duplicate facts and records their origin; archive hides one fact.
 * @param project - Host-resolved project.
 * @param owner - Current primary Session.
 * @param suggestionId - Suggestion to apply.
 * @returns The applied suggestion record.
 */
async applyConsolidation(project: WorkspaceId, owner: SessionId, suggestionId: MemorySuggestionId): Promise<MemorySuggestionRecord>

/**
 * Roll back an applied suggestion, restoring only facts still archived by that suggestion.
 * @param project - Host-resolved project.
 * @param owner - Current primary Session.
 * @param suggestionId - Suggestion to roll back.
 * @returns The rolled-back suggestion record.
 */
async rollbackConsolidation(project: WorkspaceId, owner: SessionId, suggestionId: MemorySuggestionId): Promise<MemorySuggestionRecord>

/**
 * List archived facts the owner can recover by rolling back their suggestion.
 * @param project - Host-resolved project.
 * @param owner - Current primary Session.
 * @returns Detached archived facts including preserved evidence.
 */
archivedFacts(project: WorkspaceId, owner: SessionId): MemoryArchivedFact[]

/**
 * Explicitly share one active fact with another project. Only the source owner can create a share.
 * @param project - Source project.
 * @param owner - Source primary Session.
 * @param id - Active fact to share.
 * @param targetProject - Recipient project.
 * @returns The existing or newly created share record.
 */
async share(project: WorkspaceId, owner: SessionId, id: MemoryId, targetProject: WorkspaceId): Promise<MemoryShareRecord>

/**
 * Remove an explicit share from either its source or target project.
 * @param project - Source or target project.
 * @param owner - Primary Session of that project.
 * @param shareId - Share to remove.
 */
async unshare(project: WorkspaceId, owner: SessionId, shareId: MemoryShareId): Promise<void>

/**
 * List explicit shares touching a project.
 * @param project - Source or target project.
 * @param owner - Optional primary Session; when present, ownership and access are enforced.
 * @returns Share records in chronological order.
 */
sharesFor(project: WorkspaceId, owner?: SessionId): MemoryShareRecord[]

/**
 * List explicit shares touching a project.
 * @param project - Source or target project.
 * @param owner - Optional primary Session; when present, ownership and access are enforced.
 * @returns Share records in chronological order.
 */
shares(project: WorkspaceId, owner?: SessionId): MemoryShareRecord[]

/**
 * Replace the approved content and evidence with one content-free receipt.
 * @param project - Host-resolved project.
 * @param owner - Confirming primary Session.
 * @param id - Target fact.
 */
async forget(project: WorkspaceId, owner: SessionId, id: MemoryId): Promise<void>

/**
 * List deletion receipts separately from searchable content.
 * @param project - Host-resolved project.
 * @returns Only identity and time for each removal.
 */
receipts(project: WorkspaceId): MemoryReceipt[]

/**
 * Render only complete relevant summaries for the durable request context.
 * @param project - Host-resolved project.
 * @param query - Current owner request.
 * @param contextWindow - Advertised context in tokens. No injection without a known window.
 * @returns A literal, size-bounded context section.
 */
context(project: WorkspaceId, query: string, contextWindow: number): string
```

Types: [SessionId](core.md)

Source: [`packages/workspace/memory/src/index.ts`](../../packages/workspace/memory/src/index.ts)

<a id="ctxprojectobservability--projectobservability"></a>

### `ctx.projectObservability` — `ProjectObservability`

Project observability plugin. When enabled it sends OTLP/JSON spans carrying only opaque identifiers, statuses, tool names, and audit action names. A parent project span groups Run, verification, tool, and audit spans.

```ts cordis-catalog
/**
 * End open spans and flush the trace channel within the configured deadline.
 * @returns completion after delivery settles or the cancellation deadline aborts it.
 */
async shutdown(): Promise<void>
```

Source: [`packages/workspace/project-observability/src/index.ts`](../../packages/workspace/project-observability/src/index.ts)

<a id="ctxprojectteamidentity--projectteamidentity"></a>

### `ctx.projectTeamIdentity` — `ProjectTeamIdentity`

Host provider for the optional project's Team membership.

```ts cordis-catalog
/**
 * Execute a team command after the Host authenticates the project owner.
 * @param leadId - Primary Session of the target project.
 * @param command - Owner action and its validated wire parameters.
 * @param signal - Caller lifetime before command admission.
 * @returns The committed outcome or an expected denial.
 */
executeOwnerCommand(leadId: SessionId, command: ProjectTeamCommand, signal: AbortSignal): Promise<ProjectTeamCommandResult>

/**
 * Resolve the actor from the live Lead roster.
 * @param sessionId - Exact Session id published by the Host Agent registry.
 * @param leadId - Candidate Lead from the immutable parent, or the Session itself.
 * @returns The actor, if the enabled Team recognizes the Session.
 */
actorOf(sessionId: SessionId, leadId: SessionId): ProjectTeamActor | undefined

/**
 * Read the preset enforced by the currently composed Team runtime.
 * @param sessionId - Exact live member session.
 * @param leadId - Its owning project Lead.
 * @returns The enforced execution preset.
 */
permissionOf(sessionId: SessionId, leadId: SessionId): ProjectTeamPermission

/**
 * Select a preset on behalf of the authenticated project owner.
 * @param leadId - Primary session of the target project.
 * @param memberId - Exact active member, or undefined to update future members.
 * @param preset - Selected member execution preset.
 * @param acknowledged - Owner acknowledgement of the Full access risk.
 * @returns The committed selection.
 */
setPermission(leadId: SessionId, memberId: SessionId | undefined, preset: ProjectTeamPermission, acknowledged: boolean): Promise<ProjectTeamPermission>

/**
 * Drain active owners and settle the mapped child tasks before parent closure.
 * @param leadId - Primary Session authorizing child cleanup.
 * @param parentId - Project task whose child work must close.
 * @param reason - The owner approved cancellation or a replacement plan.
 */
closeChildren(leadId: SessionId, parentId: ProjectTaskId, reason: 'cancelled' | 'superseded'): Promise<void>
```

Types: [SessionId](core.md)

Source: [`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

<a id="ctxterminalcontroller--terminalcontroller"></a>

### `ctx.terminalController` — `TerminalController`

Typed Remote control of transient Session-owned terminal processes.

```ts cordis-catalog
/**
 * Read the Session's current directory and terminal limits without filesystem validation or shell lookup.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - request cancellation.
 * @returns the logged current directory and terminal limits; retained terminals keep their own process directories.
 */
@Remote environment(agent: Agent, signal: AbortSignal): TerminalEnvironment

/**
 * Discover installed shells in the Session's execution environment.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - request cancellation.
 * @returns verified profiles, with the configured or system default first.
 */
@Remote shells(agent: Agent, signal: AbortSignal): Promise<TerminalShell[]>

/**
 * List retained terminals without resolving or activating an Agent.
 * @param sessionId - displayed Session identity, including offline history.
 * @returns terminals retained for this Host lifetime.
 */
@Remote list(sessionId: SessionId): WebTerminalInfo[]

/**
 * Allocate a user shell once for a caller-generated identity, without Agent sandbox or approval restrictions.
 * @param agent - Session owner supplied by the Gateway.
 * @param request - initial dimensions and idempotency identity.
 * @param signal - allocation cancellation; committed terminals survive disconnection.
 * @returns the existing or newly committed terminal.
 */
@Remote async create(agent: Agent, request: TerminalCreateRequest, signal: AbortSignal): Promise<WebTerminalInfo>

/**
 * Retain an existing terminal for a window without activating its Agent or taking input control.
 * @param sessionId - owning Session identity, including an inactive saved layout.
 * @param id - retained Host terminal identity.
 * @param signal - physical Remote stream cancellation.
 * @returns a hold acknowledgement followed by an open lifetime stream.
 */
@Remote({ mode: 'stream' }) retain(sessionId: SessionId, id: WebTerminalId, signal: AbortSignal): AsyncIterable<TerminalRetentionFrame>

/**
 * Attach terminal input and output to one physical Remote stream.
 * @param agent - Session owner supplied by the Gateway.
 * @param id - terminal identity.
 * @param signal - attachment cancellation; the process remains alive and input is never replayed.
 * @returns screen recovery, output, writable state and provider-acceptance acknowledgements.
 */
@Remote({ mode: 'stream' }) attach(agent: Agent, id: WebTerminalId, signal: AbortSignal): RemoteStream<TerminalFrame, TerminalInput>

/**
 * Rename a terminal without changing its shell.
 * @param agent - Session owner supplied by the Gateway.
 * @param id - terminal identity.
 * @param title - nonempty display title, at most 120 characters.
 */
@Remote rename(agent: Agent, id: WebTerminalId, title: string): void

/**
 * Close an identity to future creation and kill its process range; repeated closes succeed.
 * @param agent - Session owner supplied by the Gateway.
 * @param id - terminal identity.
 * @returns after provider cleanup succeeds. A failure retains the terminal for retry.
 */
@Remote async close(agent: Agent, id: WebTerminalId): Promise<void>
```

Types: [Agent](core.md) · [RemoteStream](typert.md) · [SessionId](core.md)

Source: [`packages/api/terminal-controller/src/index.ts`](../../packages/api/terminal-controller/src/index.ts)

<a id="ctxworkspacecontroller--workspacecontroller"></a>

### `ctx.workspaceController` — `WorkspaceController`

Host service backing the generated `ctx.remote.workspace` namespace.

```ts cordis-catalog
/**
 * Create or idempotently resolve one Workspace over an existing directory.
 * @param request - directory path to register.
 * @returns the Workspace and whether this call created it.
 */
@Remote('create') create(request: WorkspaceCreateRequest): Promise<WorkspaceCreateValue>

/**
 * Read the current project graph without opening or changing a conversation.
 * @param workspaceId - workspace whose graph belongs to the local owner.
 * @param signal - caller lifetime.
 * @returns current plan, task states, run and artifact metadata, and evidence references.
 */
@Remote('projectGraph') projectGraph(workspaceId: WorkspaceId, signal: AbortSignal): WorkspaceProjectGraph

/**
 * Execute a collaboration command in the project's owner scope.
 * @param request - Project identity and requested team action.
 * @param signal - Caller lifetime before command admission.
 * @returns The committed result or an expected rejection.
 */
@Remote('teamCommand') async teamCommand(request: WorkspaceTeamCommandRequest, signal: AbortSignal): Promise<ProjectTeamCommandResult>

/**
 * Initialize or reuse the default Workspace during first-use startup. The
 * directory name is fixed, so the Host never renames or relocates an
 * existing default; its initial title is that same name, which browser
 * consumers label in the reader's language.
 * @param signal - caller lifetime; cancels native directory lookup.
 * @returns the durable Workspace, or undefined when first-use initialization is ineligible; creates no Session or message.
 */
@Remote('initializeDefault') async initializeDefault(signal: AbortSignal): Promise<WorkspaceValue | undefined>

/**
 * Rename one Workspace to a unique non-blank title.
 * @param request - Workspace identity and proposed title.
 * @returns the updated Workspace projection.
 */
@Remote('rename') rename(request: WorkspaceRenameRequest): Promise<WorkspaceValue>

/**
 * Remove one Workspace registration while retaining files and Sessions.
 * @param request - Workspace identity to remove.
 * @returns deletion confirmation.
 */
@Remote('delete') delete(request: WorkspaceDeleteRequest): Promise<WorkspaceDeleteValue>

/**
 * Move one Workspace within the registry display order.
 * @param request - moved Workspace and optional anchor.
 * @returns the complete resulting Workspace order.
 */
@Remote('insertBefore') insertBefore(request: WorkspaceInsertBeforeRequest): Promise<WorkspaceOrderValue>

/**
 * Move one accounted Session within a Workspace.
 * @param request - Workspace, Session, and optional anchor identities.
 * @returns the updated Workspace projection.
 */
@Remote('insertSessionBefore') insertSessionBefore(request: WorkspaceInsertSessionBeforeRequest): Promise<WorkspaceValue>

/**
 * Hide one known Session from Workspace grouping surfaces.
 * @param request - Session identity to archive.
 * @returns the complete resulting archive set.
 */
@Remote('archiveSession') archiveSession(request: WorkspaceArchiveSessionRequest): Promise<WorkspaceArchiveValue>

/**
 * Restore one archived Session to Workspace grouping surfaces.
 * @param request - Session identity to unarchive.
 * @returns the complete resulting archive set.
 */
@Remote('unarchiveSession') unarchiveSession(request: WorkspaceUnarchiveSessionRequest): Promise<WorkspaceArchiveValue>

/**
 * Surface one known unarchived Session ahead of unpinned Sessions.
 * @param request - Session identity to pin.
 * @returns the complete resulting pin set, most recently pinned first.
 */
@Remote('pinSession') pinSession(request: WorkspacePinSessionRequest): Promise<WorkspacePinValue>

/**
 * Remove one Session's pin without changing its saved Session order.
 * @param request - Session identity to unpin.
 * @returns the complete resulting pin set, most recently pinned first.
 */
@Remote('unpinSession') unpinSession(request: WorkspaceUnpinSessionRequest): Promise<WorkspacePinValue>

/**
 * Stream a complete Workspace baseline followed by ordered increments. A
 * non-owner receives only the Workspaces and Sessions `allows()` admits.
 * When a delivered Workspace is no longer admitted at its next change or
 * the next order change, the stream sends a `replace` frame with the
 * complete filtered state instead of a `remove`, because a Client never
 * resurrects a removed Workspace; a `remove` frame reports a deletion and
 * reaches only a Client that received that Workspace.
 * @param signal - generation cancellation.
 * @returns baseline followed by ordered Workspace increments.
 */
@Remote({ mode: 'stream' }) async *follow(signal: AbortSignal): AsyncIterable<WorkspaceFollowFrame>
```

Types: [WorkspaceProjectGraph](workspace.md#project-graph)

Source: [`packages/api/workspace-controller/src/index.ts`](../../packages/api/workspace-controller/src/index.ts)

<a id="ctxworkspacefiles--workspacefiles"></a>

### `ctx.workspaceFiles` — `WorkspaceFiles`

Host Remote file reads and workspace directory observations over the composed filesystem.

```ts cordis-catalog
/**
 * Read one page of lines from a UTF-8 file readable by the filesystem backend.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - absolute path or path relative to the workspace root; files outside it are allowed.
 * @param range - the line window; omitted fields take the page defaults.
 * @param signal - caller cancellation.
 * @returns the page, the file's version at the stat before it, and whether it reaches the last line.
 */
@Remote async read( workspaceFileScope: WorkspaceFileScope, path: string, range: WorkspaceFileRange, signal: AbortSignal, ): Promise<WorkspaceFileText>

/**
 * Read a complete regular file or one byte range without text decoding.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - target path, absolute or workspace-relative; relative to the base file's directory when provided.
 * @param options - optional base file and range; without a range the complete-file cap applies.
 * @param signal - caller cancellation.
 * @returns native bytes with the file's version and size at the preceding stat, byte offset, and EOF marker.
 */
@Remote async readBytes( workspaceFileScope: WorkspaceFileScope, path: string, options: WorkspaceByteReadOptions, signal: AbortSignal, ): Promise<WorkspaceFileBytes>

/**
 * Report one regular file's identity, version, and size without its content.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - absolute path or path relative to the workspace root; files outside it are allowed.
 * @param signal - caller cancellation.
 * @returns the file's absolute path, current version, and byte size.
 */
@Remote async stat(workspaceFileScope: WorkspaceFileScope, path: string, signal: AbortSignal): Promise<WorkspaceFileStat>

/**
 * List the direct children of one directory inside the Session's workspace.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - workspace path, absolute or relative to the workspace root.
 * @param signal - caller cancellation.
 * @returns the directory's children in the backend's stable name order, bounded by the entry cap.
 */
@Remote async list(workspaceFileScope: WorkspaceFileScope, path: string, signal: AbortSignal): Promise<WorkspaceDirectoryListing>

/**
 * Watch one file or a directory's direct entries in the Session's filesystem.
 * Files use the backend's read authority; directories remain workspace-scoped.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - target path; the Host determines its type and confines directories to the workspace.
 * @param signal - generation cancellation.
 * @returns `ready` once the target watch is active, then current metadata for queued and live invalidations.
 * @throws RemoteError when watching is unavailable or a directory is outside the workspace.
 */
@Remote({ mode: 'stream' }) changes(workspaceFileScope: WorkspaceFileScope, path: string, signal: AbortSignal): AsyncIterable<WorkspaceFileWatchFrame>
```

Source: [`packages/api/workspace-files/src/index.ts`](../../packages/api/workspace-files/src/index.ts)

<a id="ctxworkspaceregistry--workspaceregistry"></a>

### `ctx.workspaceRegistry` — `WorkspaceRegistry`

Durable workspace registry. Startup waits for `sessionPersistence`, builds one canonical-cwd header index, and completes the one-time history bootstrap before the service becomes active. The persistence dependency is mandatory so an unavailable peer can never be mistaken for an empty history and commit the initialized marker.

```ts cordis-catalog
/**
 * Read the selected room's local registrations without opening a Session.
 * @param workspaceId - Owner-selected project.
 * @param signal - Current room lifetime.
 * @returns Public labels and registration states, or null on a local read failure.
 */
async roomAgents(workspaceId: WorkspaceId, signal: AbortSignal): Promise<readonly LocalRoomAgent[] | null>

/**
 * Create or reuse a workspace for an existing directory. The fully qualified
 * path is canonicalized through `fs.realpath`; a relative, nonexistent, or
 * non-directory path rejects. Repeated calls for the same canonical path
 * return the existing entity without changing its title.
 * A newly created workspace is prepended to the durable registry order.
 * Different canonical paths may share a display title.
 * @param path - Existing directory to own, in a fully qualified path spelling.
 * @param title - Display title used only when a new record is created.
 * @returns the existing or newly durable workspace.
 */
async create(path: string, title?: string): Promise<Workspace>

/**
 * Initialize the default Workspace only while both the registry and Session
 * history are empty. Repeated requests reuse its durable identity; deleting
 * that registration permanently disables automatic creation.
 * @param resolveDirectory - resolve the absolute directory; called only for
 * eligible creation, inside the registry mutation queue. Missing directories
 * are created recursively before registration, and the initial title is the
 * requested directory's own final segment — not the canonical one, so a
 * symlink at that path does not retitle the Workspace after its target.
 * After resolution, caller cancellation does not roll back creation or registration.
 * @returns the initialized Workspace, or undefined when automatic creation is ineligible.
 */
initializeDefault(resolveDirectory: () => Promise<string>): Promise<Workspace | undefined>

/**
 * Look up a workspace by id.
 * @param id - Workspace id.
 * @returns the workspace, or `undefined` when unknown.
 */
get(id: WorkspaceId): Workspace | undefined

/**
 * Synchronous workspace projection in durable registry order. Every
 * entity's `sessionIds` getter is already filtered by the startup/live
 * canonical-cwd header index; this method performs no persistence reads.
 * @returns a fresh ordered array of workspace entities.
 */
list(): Workspace[]

/**
 * Delete one workspace registration while retaining its directory and every
 * session log. The durable order is updated before the table deletion; a
 * failed table write restores the prior order and keeps the entity
 * published. Unknown ids are an idempotent no-op for domain callers.
 * @param id - Workspace registration to remove.
 * @returns `true` when a record was deleted, `false` when it was unknown.
 */
delete(id: WorkspaceId): Promise<boolean>

/**
 * Move one workspace within the durable display order, DOM-insertBefore-like.
 * With an anchor it lands before that workspace; without one it appends.
 * @param id - Workspace to move.
 * @param beforeId - Workspace anchor; omitted appends.
 * @returns the complete committed workspace order.
 */
insertBefore(id: WorkspaceId, beforeId?: WorkspaceId): Promise<readonly WorkspaceId[]>

/**
 * Archive one session durably. The session must exist (live or in session
 * persistence); its workspace accounting — or lack of one — is irrelevant.
 * Without `stopActivity` the session must also be inactive: the
 * `workspace/session-activity` waterfall is asked once, and any reported
 * activity rejects with {@link WorkspaceActiveSessionError} before anything
 * is written. With `stopActivity` the archive is written without an
 * activity check, and the `workspace/session-stop` providers are then asked
 * to stop the session's work: the durable archive set is what a provider's
 * `agent/pre-step` gate reads, so every wake the stops induce is already
 * blocked. Archiving drops the session's pin in the same durable write
 * (pinning and archival are mutually exclusive). An already archived id
 * resolves without writing, asking, or stopping.
 * @param sessionId - The session to archive.
 * @param options - Whether running work is stopped instead of refusing.
 * @returns resolution after durability and, with `stopActivity`, after every stop request was issued.
 */
archiveSession(sessionId: SessionId, options: ArchiveSessionOptions = {}): Promise<void>

/**
 * Unarchive one session durably by dropping it from the registry-global
 * archive set; the accounting slot was never touched, so the session
 * returns to its recorded position. Unarchiving runs no session-existence
 * check because removing an id cannot introduce an unknown one, so an
 * entry whose session is gone still resolves. An id that is not archived
 * resolves without writing.
 * @param sessionId - The session to unarchive.
 * @returns resolution after durability.
 */
unarchiveSession(sessionId: SessionId): Promise<void>

/**
 * Pin one session durably, prepending it to the registry-global pin set.
 * The session must exist (live or in session persistence) and must not be
 * archived. An already pinned id resolves without writing or reordering.
 * @param sessionId - The session to pin.
 * @returns resolution after durability.
 */
pinSession(sessionId: SessionId): Promise<void>

/**
 * Unpin one session durably by dropping it from the registry-global pin
 * set. Unpinning runs no session-existence check because removing an id
 * cannot introduce an unknown one, so an entry whose session is gone still
 * resolves. An id that is not pinned resolves without writing.
 * @param sessionId - The session to unpin.
 * @returns resolution after durability.
 */
unpinSession(sessionId: SessionId): Promise<void>

/**
 * Resolve by canonical directory path without creating or mutating a
 * workspace. A missing path rejects during `realpath`; an existing unowned
 * directory returns `undefined`.
 * @param path - Existing directory path in a fully qualified spelling.
 * @returns the workspace owning the canonical path, when one exists.
 */
async resolveByPath(path: string): Promise<Workspace | undefined>
```

Types: [SessionId](core.md)

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspace-events"></a>

### `workspace/*` events

<a id="workspaceproject-audit--emit"></a>

#### `workspace/project-audit` — emit

Report one committed project audit entry after its durable write resolves. Listeners must not mutate project state or echo user content; a listener failure is contained.

```ts cordis-catalog
/**
 * Report one committed project audit entry after its durable write resolves.
 * Listeners must not mutate project state or echo user content; a listener failure is contained.
 * @param event - owning Workspace identity and the committed audit entry.
 * @mode emit
 */
'workspace/project-audit'(event: ProjectAuditEvent): void
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspaceproject-deleted--parallel"></a>

#### `workspace/project-deleted` — parallel

Remove dependent records after the deletion receipt becomes durable. A failed listener leaves the receipt available for recovery on restart.

```ts cordis-catalog
/**
 * Remove dependent records after the deletion receipt becomes durable.
 * A failed listener leaves the receipt available for recovery on restart.
 * @param id - Deleted project.
 * @mode parallel
 */
'workspace/project-deleted'(id: WorkspaceId): Promise<void>
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-activity--waterfall"></a>

#### `workspace/session-activity` — waterfall

Ask the composed providers what still runs for a session before it is archived. A listener prepends its own SessionActivity entries to the result of `next()`; the registry's innermost callback returns an empty list, so a composition without providers archives freely. Any non-empty result refuses the archive without a write.

```ts cordis-catalog
/**
 * Ask the composed providers what still runs for a session before it is
 * archived. A listener prepends its own {@link SessionActivity} entries to
 * the result of `next()`; the registry's innermost callback returns an
 * empty list, so a composition without providers archives freely. Any
 * non-empty result refuses the archive without a write.
 * @param request - the session about to be archived.
 * @param next - delegate to the remaining providers.
 * @mode waterfall
 */
'workspace/session-activity'( request: SessionActivityRequest, next: () => Promise<readonly SessionActivity[]>, ): Promise<readonly SessionActivity[]>
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-stop--parallel"></a>

#### `workspace/session-stop` — parallel

Stop a session's running work because the caller archived it with `stopActivity`; the archive set is durable when this dispatches. Each provider stops its own families — cancelling a turn, its subagent descendants, owned jobs, or active schedules — through the same cancel paths the user's own stop actions use, so the session log ends every open turn regularly and a later unarchive can continue the conversation. Listeners issue their stop requests without waiting for running work to settle; a listener may await its own durability barrier. A rejection is logged by the registry and does not undo the archive.

```ts cordis-catalog
/**
 * Stop a session's running work because the caller archived it with
 * `stopActivity`; the archive set is durable when this dispatches. Each
 * provider stops its own families — cancelling a turn, its subagent
 * descendants, owned jobs, or active schedules — through the same cancel
 * paths the user's own stop actions use, so the session log ends every
 * open turn regularly and a later unarchive can continue the
 * conversation. Listeners issue their stop requests without waiting for
 * running work to settle; a listener may await its own durability
 * barrier. A rejection is logged by the registry and does not undo the
 * archive.
 * @param request - the session being archived.
 * @mode parallel
 */
'workspace/session-stop'(request: SessionActivityRequest): Promise<void> | void
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)
<!-- END GENERATED cordis-surface -->
