---
description: "Workspace entity registry (ctx.workspaceRegistry) for hosts choosing, mounting, or debugging durable workspace records and header-validated session membership."
kind: "package-reference"
---

# @deepseek-ai/dsh-workspace

After recording a project deletion, the registry waits for `workspace/project-deleted` listeners to remove dependent data. [Project memory](../memory/README.md) also checks the deletion receipt at startup. Folder contents and Session logs survive project removal.

For an owner-authorized review the author may return PCS_REVIEW on the first line followed by a draft. The adapter sends that draft to the selected reviewer. The reviewer's answer resumes only the author's original task thread. The final response cannot delegate again. SQLite retains the grant, exact delivery IDs, adapter prompts and outputs locally. The workbench displays messages, not the adapter instructions. These records can contain private project content.

For a local MCP text tool, create `PCS_HOME/peers/mcp.json` before startup. Example `[{"id":"mcp-review","name":"Review","url":"http://127.0.0.1:8000/mcp","tool":"review","argument":"text"}]`. Only loopback Streamable HTTP and one-time calls are supported.

In standalone PCS, Workbench detects Codex, Claude Code, dsh, Gemini and Cursor Agent on PATH. Register starts a detached adapter. Each request runs its CLI with a local login and restricted options. Continuing a conversation resumes its native handle per workspace and sender. Disconnect stops the idle adapter. While PCS is running, the workspace registry checks for expired heartbeats every 5 seconds (peerRecoveryIntervalMs). After 15 seconds without a heartbeat it attempts one restart per explicit CLI registration if the executable path still matches. Reconnect manually after another failure or for MCP. Interrupted calls are never automatically replayed. The local SQLite file under PCS_HOME/peers retains message bodies separately from the routing index. Only share data with trusted tools. Project approval presets do not grant external clients permission to write or run commands.

Register only trusted local programs. For authorized reviews and manual handoffs, PCS starts Codex or Claude Code in a temporary directory. It requests read-only mode without shell tools from Codex and disables tools in Claude Code. The Host does not isolate these processes. A program that ignores its options can write files accessible to your account and launch other programs. Ordinary messages to other clients or MCP tools do not have these restrictions.

Before delivery, PCS records the owner authorization, project task and Run. The project audit links the participants and outcome by correlation ID. A successful Run leaves the task awaiting verification. Its evidence identifies the peer mailbox, local event sequence and reply digest. The mailbox retains the original text.

The `workspace` plugin owns the deployment defaults for project execution. Set `maxStepsPerRun` (64), `maxRunDurationMs` (1,800,000), or `maxRetriesPerTask` (3) in its Cordis config. A tool-free routing suggestion gets at most `maxRoutingAdviceMs` (30,000) within the remaining Run duration. Only local inspections share the three-second read window. Task `limits.steps`, `limits.durationMs`, and `limits.attempts` override the corresponding defaults. Attempts include the initial Run and are counted by task ID. A replacement plan creates new task IDs. The project audit binds team permission selections and exact file grants to the local primary session. A file grant expires with its Run. Import retains historical audit rows and assigns a new primary identity with workspace write defaults.

English | [中文](README.zh.md)

The project stores review rounds with their task, author Run, scoped write receipts, file digests and rule version. `automaticCodeReview` defaults to true. `defaultReviewLevel` selects the project review depth: `quick` (2 lenses), `standard` (5 lenses, default) or `deep` (6 lenses including security). A verification may override it with `review_level` and a recorded `review_reason`; the round records its level, lenses and reason. Each task admits up to `maxReviewRounds` (3) rounds. Each request accepts up to `maxReviewBytes` (131,072) bytes of frozen evidence. A reviewer gets one model step from the author's budget and no tool authority. Reviewer Runs have their own identities and never use author retries. An incomplete round at the step or duration limit retains its report and stops the Run. Filter `listCodeReviews` by task, base commit or diff hash.

When the last dispatched file write or edit reports failure, the Run ends with `file-write-failed`. A missing or uncertain result stays in the ledger for inspection. Reopening the project does not repeat the change.

## Summary

Use this package to keep an ordered, persistent list of project directories and the sessions run in each directory. Hosts can build project sidebars, hide sessions from grouping without deleting their histories, and remove projects without deleting folders, files, or sessions. Re-adding a removed directory creates a fresh project; an existing project's sessions stay grouped when its directory disappears. Choose it for GUI or host workflows that need durable project grouping; it is invisible to models and adds no prompt or request-context cost, but requires session persistence and storage backends.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The project records each route, exclusions, checks and decisions by owner request. Deferral keeps the task waiting for input. One answer makes it ready. On reopening the primary Session, a ready decision or handoff with no Run resumes once. A successful Worker receipt leaves the task in verification until the primary reply completes. The Host reserves the reply turn before calling the model. Interrupted attempts without a confirmed result block for inspection in the inbox. Imported tasks retain their old Session and cannot dispatch in the destination.

Only the assigned Worker's active Run can record a refusal for its Session. The audit links the original event number to the Run once and keeps a fixed tool category without arguments or source text.

Use this package to give the product a project list: named directories the user works in, the sessions that ran in each, a stable order, and a way to hide sessions without losing them or bring them back. The API contracts behind each action live in the implementation section.

### When to use it

Use it when the product shows a persistent workspace surface — a sidebar, session grouping, or automation that names directories and orders them. It is invisible to the model, so it adds no token or request cost. Skip it when there is no grouping surface; nothing else in the harness needs it.

### Setting up

The package needs a session store, a session persistence backend, and the storage rows that keep its records. A minimal composition:

```yaml
- name: '@deepseek-ai/dsh-session'
- name: '@deepseek-ai/dsh-session-persistence-jsonl'
- name: '@deepseek-ai/dsh-storage'
- name: '@deepseek-ai/dsh-storage-json'
- name: '@deepseek-ai/dsh-storage-domain'
  config:
    backend: json
- name: '@deepseek-ai/dsh-workspace'
```

With these rows mounted, creating a project shows up in the list immediately and survives a restart; the first start also groups existing sessions by the directory they ran in. If a required peer is missing, the workspace feature stays unavailable until it is mounted.

Hosts use `ctx.workspaceRegistry.projects` to reserve a primary conversation and manage goals, tasks, runs, artifact versions, and audit data in the separate v1 project record. Task commands serialize with their audit write and return structured rejections. The v1 archive keeps relative artifact paths and source Session receipts. Export and import clear approval identifiers from Run checkpoints. Import rejects a checkpoint that refers to the wrong Run, task, plan revision or artifact. A reused artifact must appear in the Run’s references. The destination gets a new primary Session. Historical receipts cannot verify new work.

### Creating and ordering projects

Create a project from any fully qualified directory that exists: filesystem roots such as `C:\` and ordinary directories are valid. Relative paths, Windows drive-relative paths such as `C:work`, missing paths, and files are rejected without creating a project; creating a project for a directory that already has one returns the existing project unchanged. Rename a project at any time, and move it to any position in the list:

```text
// Host consumer code, after the composition above is loaded:
const project = await ctx.workspaceRegistry.create('/path/to/dir', 'My Project')
await project.setTitle('Renamed')
ctx.workspaceRegistry.list() // shows the project, newest first
```

<a id="first-use-workspace"></a>
### First-use Workspace

`initializeDefault(resolveDirectory)` initializes the default Workspace without creating a Session. Initial creation requires an empty Workspace registry and no live, persisted, or archived Session, including Sessions without a working directory. The registry checks persistent history directly; an empty visible sidebar is insufficient.

The directory resolver runs inside the mutation queue only when creation is eligible. It returns an absolute path; the registry creates missing parent directories, canonicalizes the path, rechecks Session history, and commits the Workspace with its initialization marker, titled after the requested directory's final segment rather than the canonical one, so a symlink at that path does not retitle the Workspace after its target. An existing directory is reused; a file conflict or directory failure rejects initialization. The [Host controller](../../api/workspace-controller/README.md#first-use-workspace) supplies the Documents path policy.

The first successful registration records its identity durably. Repeated calls return it without resolving a directory again; renaming keeps that identity, and deleting its registration does not permit another automatic creation. Directory or registration failure leaves initialization unset for retry. Directories created before a later failure remain on disk. Once directory resolution succeeds, caller cancellation does not roll back directory creation or registration. The [historical first-use decision](../../../.agents/notes/archived/feature/2026-09-20-default-workspace.md) explains this lifetime.

### Grouping sessions under a project

A session joins the project of the directory it runs in: create a session in a project's directory and it appears under that project, newest first. A session can only belong to one project. A new session must have a recorded directory that resolves to the project's directory. Already-accounted sessions keep their project and order when their fully qualified recorded path is missing, including a dangling symlink; renaming or reordering the project does not remove that ownership. Missing headers, invalid recorded paths, existing mismatched directories, and filesystem failures other than ENOENT remain excluded. Keeping ownership does not recreate the directory or relax new-session attachment, so a fork can still fail to attach while the directory is missing.

### Hiding and restoring sessions, and removing projects

Hide a session from the grouping when it should stop appearing there: it disappears from the visible list, while its session, history, and place in the project stay intact. A session with running work — its own turn, a running subagent, a background job, or an active reminder — is not hidden underneath that work: the registry refuses with the list of what runs, and a caller that asks to stop the work first has it stopped the way the user's own stop actions do, then hidden. Restore a hidden session when it should appear again: it returns to its recorded position under its project, or to the ungrouped sessions when it belongs to none, and continues the conversation from a regularly ended log. Remove a project when it is no longer needed: it leaves the list, and its folder, files, and session histories are never touched — those sessions become ungrouped. Adding the same directory again afterwards starts a fresh project without the old sessions.

Workspace registration does not establish ownership of its directory. A future destructive filesystem action must be separately named, explicitly confirmed, and enforce ownership and safety checks.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

PCS can reserve a primary Session for a workspace. The project registry persists either the eligible Session supplied by the first caller or a new identity. Concurrent opens of the same workspace share the reservation.

Pass the captured `planRevision(id)` to `reviewPlan` for Session proposals. The audit binds owner consent to the workspace, source call, ordered content and revision. The review expires after `maxRunDurationMs` from proposal. Reopening interrupts unanswered reviews. The highest mode event sequence in the primary Session takes precedence over late snapshots. Leaving planning clears only the mode restriction. An ineligible revision during a paused Run preserves the prior approval and its original deadline. Trusted local callers without a Session can use `plan`. Zero means no current plan. A stale revision rejects the request before child closure and again at commit. Replayed Session proposals are rejected. Offline replay returns the saved plan.

The project registry stores the execution ledger and one current checkpoint per Run in the v1 project file. An unresolved dispatch blocks additional effects until a saved result, a verified file state, or an approved review resolves it. Checkpoints retain references to the last tool result, outstanding operations, artifact versions, and approvals. An identical checkpoint skips storage. When a new Run registers unchanged contents, it links to the existing artifact version without changing the version’s original Run. A reopened primary conversation marks its interrupted attempts failed and keeps their checkpoints for recovery.

Each local report decision appends an immutable version and an audit entry. Status versions retain the original draft’s path, Run, registration, content hash and size. An acknowledgement closes the inbox reminder without creating another version. A changed project invalidates an inspection in progress. History readers check every transition against its original source and ordered audit entries.

A project with paused memory or imported history stores the live record inside a `pcs.project-local` version 1 envelope. Readers that only understand flat records reject the envelope. Clearing both options restores the flat layout. Imported history belongs to a new primary Session. It grants no tool permissions, supplies no prompt context and never writes to the workspace directory. The legacy metadata export excludes both options.

A one-shot decision belongs to one operation or one manual review. A reopened Host reconciles saved intents before it accepts another write. It never dispatches a saved intent. Repeated file grants belong to the current Host, member, active Run and canonical relative path. A permission change or the original Run deadline ends the grant. The audit remains available after restart.

A Team reassignment checks the replacement executor and the task’s remaining attempts before stopping the previous executor. Releasing or reassigning an open Team task after a Host interruption keeps its terminal Run and checkpoint in project history.

The project audit binds each room action to the local owner and current Lead. `roomView` folds read positions, threads, open mentions, invitations, removals and shared files in audit order. Positions belong to one Lead. Archived actions stay historical after import or a Lead change. Replies cannot advance tasks or approve operations. A shared file pins an existing project artifact version; the room never copies file bytes, only the owner can share or unshare it, duplicate shares are refused, and unsharing leaves the artifact library unchanged.

`recordModelEvent` saves a request or route change in the owning project audit. It records the model, provider, role, turn, step, attempt and outcome, plus elapsed time and returned token counts for requests. The stored fields exclude prompts and response text. A model deadline ends the Run without consuming another step.

`roomAgents` reads the selected room’s active registrations from its existing database under `PCS_HOME/peers` and local tool labels from `mcp.json`. It opens the database read-only and closes it after the query. Missing files mean no registrations. A failed read returns a retryable state. Reading never starts a client or connects to a tool.

The recovery summary selects the latest eligible attempt for a failed task or a task waiting for input, within the current plan or among standalone tasks. Unresolved operations take priority, and approved findings remain available in subsequent requests.

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the feature and points at the code that realizes them; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

- **One record per canonical path.** `fs.realpath` is the single uniqueness canon: paths are stored canonicalized, so a symlink to an owned directory collides, and uniqueness is string equality of canonical paths.
- **Membership starts from the recorded account.** The header index validates ordered `sessionIds`; missing-directory candidates retain their account, while other invalid candidates are filtered on read and pruned by the next mutation. The strict canonical-path index used for history bootstrap includes existing directories only.
- **Header-only reads.** Bootstrap and attach validation read `SessionHeader` fields only; event bodies are never loaded.
- **Two-write mutations with an explicit marker.** Create and delete persist a `pendingMutation` marker before the record/order pair can diverge, so startup completes exactly the interrupted operation and unmarked divergence fails loud as corruption.
- **Serialized writes.** Registry operations run on one operation chain; entity mutations go through `table.update` on the domain write chain, stamping `updatedAt` and deciding membership at their chain slot.

### API behavior

The local project owner can send text to a named member or ask the Host to select one with `route-message`. Both commands use the current project’s Lead and audit log.

The API has two owners: `WorkspaceRegistry` creates, orders, and deletes projects, manages their Session accounting, and pins, unpins, archives, or restores Sessions; the `Workspace` entity exposes the display title, directory status, and Session projection. Pinning requires a known, unarchived Session; archiving clears its pin in the same durable write, and restoring does not restore that pin. Per-method contracts live in [src/index.ts](src/index.ts) and [src/entity.ts](src/entity.ts).

Archive admission is a capability seam over two Host events this package declares and dispatches: `workspace/session-activity` (waterfall) asks the composed providers what still runs for a Session, and `workspace/session-stop` (parallel) asks them to stop it. `archiveSession(sessionId)` asks the activity waterfall once and rejects a non-empty answer with `WorkspaceActiveSessionError`, whose `activity` lists each family with its items — the keys are the providers' own, merged into `SessionActivityKindMap`, which this package leaves empty; `archiveSession(sessionId, { stopActivity: true })` skips the activity check, writes the archive, and then dispatches the stop event, so the durable archive set already gates every wake the stops induce; a rejecting provider is logged and the archive stays. The call resolves once every provider's stop request was issued, while the stopped work settles on its own. Both questions come after the existence check and never for an already archived id. The shipped providers are the Agent registry (the running turn), the job registry seam (owned jobs), the Subagent runtime (running descendants), and the Schedule plugin (active reminders); a composition without providers archives freely.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `WorkspaceRegistry` service, header index, bootstrap, operation serialization |
| [`src/entity.ts`](src/entity.ts) | Package-private `Workspace` implementation and its single `mutate` write path |
| [`src/spec.ts`](src/spec.ts) | Domain declaration: record schema, registry state, `defineDomain` spec |
| [`src/types.ts`](src/types.ts) | Public `Workspace` interface and `WorkspaceId` brand |
| [`src/paths.ts`](src/paths.ts) | The `realpath` uniqueness canon |

### Durable shape

The registry opens the `workspace` domain (version 2): a `workspaces` table keyed by `WorkspaceId` plus one global state holding `workspaceIds` (the authoritative display order), `archivedSessionIds`, `pinnedSessionIds`, the optional `defaultWorkspaceId` first-use identity, and the optional `pendingMutation` marker. Archive and pin sets contain Session id strings, default to empty, and carry no per-entry objects or timestamps; the pin array keeps the most recently pinned id first. Archiving clears the pin in the same global-state write without changing Workspace membership. Unarchive runs no session-existence probe, because dropping an id from the set cannot introduce an unknown one, while archive verifies the session before adding it.

### Lifecycle

On start, the registry opens the domain, completes a marked mutation if one is pending, validates stored state — duplicate paths, duplicate session accounts, and order drift all fail loud — and, when not yet initialized, bootstraps history from persisted headers before writing the initialized marker last, so an interrupted bootstrap resumes safely. A fresh empty registry is real once initialized; it never re-bootstraps.

### Failure and recovery

A create or delete whose second write fails rolls the cache and the prior order back; when both the operation and its rollback fail, the durable marker still names the interrupted operation and the next startup completes or rolls it back. A committed delete whose marker cleanup fails still reports success, and the next startup clears the marker idempotently.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when this package's view is not enough: the subsystem reference is the authoritative feature contract, and the Agent Notes record why projects start from session history and why removal is non-destructive.

- [Workspace subsystem](../../../docs/subsystems/workspace.md) — the feature contract for projects and their sessions, and the generated API for the workspace service.
- [Workspace package map](../README.md) — the group's single package and its repository position.
- [domain KV storage Agent Note](../../../.agents/notes/proposed/architecture/2026-07-24-domain-kv-storage-and-workspace.md) — why project records use the domain data form.
- [Workspace UI product-flow Agent Note](../../../.agents/notes/archived/feature/2026-07-25-workspace-ui-product-flow.md) — how the first start builds projects from session history and how the GUI orders them.
- [historical Workspace registration deletion decision](../../../.agents/notes/archived/feature/2026-07-27-workspace-registration-deletion.md) — why removing a project never deletes its folder or sessions.

-----

<a id="model-experience"></a>
## Model Experience

### Workspace records and session accounts

#### What the model sees

Nothing. `ctx.workspaceRegistry` serves workspace records to host-side consumers only: the package registers no tools, injects no prompts, and writes no session events, so no request field ever carries this package's data.

#### Token effect

Zero direct tokens on every request.

#### KV Cache effect

Independent of live requests: the package never touches a request prefix, so it cannot invalidate provider cache reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the project list is a poor fit or needs special operational care. They are current package constraints, not a task backlog.

- **Removing a project** keeps working files and raw Session logs. Its deletion record hides the primary conversation and its subagents across restarts. Search, export and re-adding the directory cannot reopen them. Finish active work in the primary Session and its subagents before removing the project. Independent forks remain accessible. Older receipts without Session ids cannot establish which history to hide.
- **Missing paths retain recorded ownership, not verified symlink history** — a removed symlink and an incorrect but missing absolute cwd cannot be distinguished from existing records; both preserve an already-accounted id. No unaccounted session is assigned by this exception, and an account already removed from storage is not reconstructed.
- **External changes are seen late** — if another process deletes or damages a directory, the project reflects it only at the next refresh or restart.
- **Archive and unarchive enforce different session checks** — a restore only drops an id from the archive set, so an entry whose session is gone still unarchives and leaves no unknown referent; a restore of an id that is not archived resolves without writing, while `archiveSession` rejects a session that is neither live nor persisted.
- **The activity check and the archive write are not one atomic step** — a turn that starts between the providers' answer and the durable write is hidden while running, and every model step whose `agent/pre-step` precedes the write still runs with its tool calls; the API Session Controller's gate ends the first step proposed after the write as `blocked`, so the exposure is bounded by that write's latency, in practice one model step.
- **Re-adding a directory starts fresh** — after removal, adding the same directory again creates a new project with an empty session list; the old sessions do not come back automatically.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open questions and directions that are not decided. It is explicitly non-authoritative — shipped behavior, limits, and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

#### Open: the `create(path, title?)` title parameter

The `title` parameter has no production caller since the gateway's create-by-name branch was removed; a code TODO proposes dropping the parameter and its `@param` clause together ([note](../../../.agents/notes/archived/simplification/2026-07-31-one-route-to-add-a-workspace.md)).

</details>
