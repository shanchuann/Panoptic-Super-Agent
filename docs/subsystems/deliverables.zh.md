# 产出物

[English](deliverables.md) | 中文

记录一轮交给用户的东西，由 [deliverables 包组](../../packages/deliverables/README.zh.md)拥有：模型通过 `present` 工具声明的文件，记在一个只写日志的 Session 事件里；这一轮改动的文件，由轮开始和轮结束时的 git 工作树快照对比得出，git 覆盖不到的路径则由文件工具每次编辑前后的整文件捕获得出，用一个只写日志的事件宣告，并在 Session 存活期间由 Host 服务连同每个所列文件在轮开始与轮结束时的对比一起提供。它们只由客户端读取，Web [产出物插件](../../packages/client/ui-deliverables/README.zh.md)在轮末渲染两者。工具行为、快照机制和配置见 [`tool-present`](../../packages/deliverables/tool-present/README.zh.md) 与 [`workspace-changes`](../../packages/deliverables/workspace-changes/README.zh.md) 的包 README。

源码：[`packages/deliverables/tool-present/src/types.ts`](../../packages/deliverables/tool-present/src/types.ts)、[`packages/deliverables/workspace-changes/src/types.ts`](../../packages/deliverables/workspace-changes/src/types.ts)

## `PresentedFile`：一条声明的交付

```ts type-equiv
/** A declared filesystem file whose current contents remain at its source path. */
interface PresentedFile {
  /** Original absolute path or path relative to the Session working directory. */
  path: string
  /** Optional description supplied by the model. */
  description?: string
}
```

## `WorkspaceChangedFile`：一个改动的文件

```ts type-equiv
/** One file changed during a turn, with line counts from git or from the whole-file captures around its file-tool edits. */
interface WorkspaceChangedFile {
  /** Path relative to the Session working directory, or an absolute Host path outside it. */
  path: string
  /**
   * Sort key and label: the relative path inside the working directory, a
   * `../` path for repository files above it, a `~` path under the home
   * directory, otherwise the absolute path. Always slash-separated.
   */
  display: string
  /** Lines added; zero for a binary or oversized file. */
  added: number
  /** Lines deleted; zero for a binary or oversized file. */
  deleted: number
  /** Present when git reported the file as binary, or when a captured side holds a NUL byte. */
  binary?: true
  /** Present when a captured side exceeded the plugin's `maxFileBytes`; the file is listed without counts or comparison. */
  oversized?: true
}
```

## `WorkspaceChangesSummary`：一轮的改动摘要

```ts type-equiv
/** Files changed during one top-level turn, kept on the Host until its Session is disposed. */
interface WorkspaceChangesSummary {
  /** The turn whose file changes this summary describes. */
  turn: number
  /** The Session working directory `path` values are relative to. */
  cwd: string
  /** Changed files in `display` order, capped at the plugin's `maxFiles`. */
  files: WorkspaceChangedFile[]
  /** Complete changed-file count, including files omitted by the cap. */
  total: number
  /** Lines added over every changed file, including files omitted by the cap. */
  added: number
  /** Lines deleted over every changed file, including files omitted by the cap. */
  deleted: number
  /** Turn-start and turn-end git tree ids plus the commit checked out at turn start. */
  snapshot?: { before: string; after: string; baseCommit?: string }
}
```

## `WorkspaceDiffHunk`：一个 unified diff hunk

```ts type-equiv
/** One unified-diff hunk with three context lines; every line keeps its `+`, `-`, or space prefix. */
interface WorkspaceDiffHunk {
  /** First line of the hunk in the turn-start content, 1-based; a side without lines starts at 1 with zero lines. */
  oldStart: number
  /** Lines of the hunk taken from the turn-start content. */
  oldLines: number
  /** First line of the hunk in the turn-end content, 1-based; a side without lines starts at 1 with zero lines. */
  newStart: number
  /** Lines of the hunk taken from the turn-end content. */
  newLines: number
  /** Hunk body in order, each line prefixed with `+`, `-`, or a space. */
  lines: string[]
}
```

## `WorkspaceFileDiff`：一个文件的对比

```ts type-equiv
/** The comparison of one listed file's turn-start and turn-end contents, computed when asked for. */
type WorkspaceFileDiff =
  | {
    kind: 'text'
    /** The listed file's `path`. */
    path: string
    /** The listed file's `display`. */
    display: string
    /** Whether the file existed at turn start. */
    before: boolean
    /** Whether the file existed at turn end. */
    after: boolean
    /** Hunks in file order; empty when both sides hold the same lines. */
    hunks: WorkspaceDiffHunk[]
    /** True when the line comparison exceeded the plugin's `diffTimeoutMs` and every line is shown as replaced. */
    coarse: boolean
  }
  /** A side git reported as binary or that holds a NUL byte; no lines are served. */
  | { kind: 'binary'; path: string; display: string }
  /** A side larger than the plugin's `maxFileBytes`; no lines are served. */
  | { kind: 'oversized'; path: string; display: string }
```

## `WorkspaceChangesReviewSnapshot`：累计冻结评审输入

```ts type-equiv
/** Frozen cumulative project diff from one commit to a recorded turn's end tree. */
interface WorkspaceChangesReviewSnapshot {
  /** Commit selected as the review baseline. */
  baseCommit: string
  /** Git tree id frozen at the end of the recorded turn. */
  endTree: string
  /** Complete changed-file count before the configured listing cap. */
  total: number
  /** Changed files in display order, capped by the recorder's `maxFiles`. */
  files: Array<{ path: string; display: string; diff: WorkspaceFileDiff }>
}
```

## `WorkspaceChanges`：提供摘要与对比的 Host 服务

```ts type-equiv
/** Serves the summaries and file comparisons the recorder keeps for live Sessions. */
interface WorkspaceChanges {
  /**
   * Opt a reserved Host-owned delegated Session identity into change recording
   * before activation so its first turn cannot race registration.
   * @param sessionId - delegated Session identity whose working-directory changes are owned by the caller.
   */
  track?(sessionId: SessionId): void
  /**
   * Remove an identity whose activation failed before a Session was published.
   * @param sessionId - delegated Session identity previously passed to `track`.
   */
  untrack?(sessionId: SessionId): void
  /**
   * Read the commit captured before tools ran in the current turn.
   * @param sessionId - live author Session.
   * @returns the commit, or undefined when no baseline is available.
   */
  reviewBase(sessionId: SessionId): Promise<string | undefined>
  /**
   * Compare only the ledger's named writes against the pinned commit before verification.
   * @param sessionId - live author Session.
   * @param baseCommit - full commit id at the start of the first attempt.
   * @param paths - workspace-relative targets of committed file writes.
   * @param signal - cancels the bounded file and instruction reads.
   * @returns scoped text hunks and committed instructions, or undefined without a live repository.
   * @throws when a target cannot be read completely and safely.
   */
  freezeReview(sessionId: SessionId, baseCommit: string, paths: readonly string[], signal: AbortSignal): Promise<{
    baseCommit: string
    instructions: Array<{ path: string; content: string }>
    files: Array<{ path: string; digest: string; diff: Extract<WorkspaceFileDiff, { kind: 'text' }> }>
  } | undefined>
  /**
   * The summary announced by one `workspace/changes` event.
   * @param sessionId - the Session that appended the event.
   * @param seq - the event's sequence number.
   * @returns the summary, or undefined once its Session was disposed or when this Host never recorded it.
   */
  summary(sessionId: SessionId, seq: number): WorkspaceChangesSummary | undefined
  /**
   * Compare one listed file's contents at turn start and turn end.
   * @param sessionId - the Session that appended the event.
   * @param seq - the event's sequence number.
   * @param index - the file's index in the summary's `files`.
   * @param signal - cancels the reads.
   * @returns the comparison, or undefined once its Session was disposed, when this Host never recorded it, or when no file has that index.
   * @throws when a snapshot read fails for a live Session.
   */
  diff(sessionId: SessionId, seq: number, index: number, signal: AbortSignal): Promise<WorkspaceFileDiff | undefined>
  /**
   * Compare the frozen end tree against a task's commit baseline, including
   * changes from earlier Worker attempts.
   * @param sessionId - the Session that appended the `workspace/changes` event.
   * @param seq - the event's sequence number.
   * @param baseCommit - full commit object id captured when the task began.
   * @param signal - cancels the snapshot reads.
   * @returns the cumulative diff, or undefined when the Session or git snapshot is unavailable.
   * @throws when git or a live snapshot read fails.
   */
  compareFromCommit(
    sessionId: SessionId, seq: number, baseCommit: string, signal: AbortSignal,
  ): Promise<WorkspaceChangesReviewSnapshot | undefined>
}
```

## 持久事件与提供的摘要

`tool-present` 通过声明合并把 `deliverables/presented: { turn; callId; files: PresentedFile[] }` 加入 `SessionEventMap`，每次 `present` 的最终结果成功时追加一条。`workspace-changes` 合并 `workspace/changes: { turn }`，在顶层轮停止时追加；该事件宣告的摘要不在日志里，而是由 `workspaceChanges.summary(sessionId, seq)` 按事件序号返回，直到 Session 释放，因此 Host 重启后重新打开的对话，先前轮次没有改动文件卡片。`workspaceChanges.diff(sessionId, seq, index, signal)` 按同样的条件对比一个所列文件。`workspaceChanges.compareFromCommit(sessionId, seq, baseCommit, signal)` 根据任务基线提交和记录的轮末树重建累计冻结差异。同一轮后来的事件替代先前的，客户端只保留最新一条。生成的[持久化目录](../persistence-catalog.zh.md#deliverablespresented--log-only)记录了两处声明位置。两个事件都不会进入模型请求。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxworkspacechanges--workspacechanges"></a>

### `ctx.workspaceChanges` — `WorkspaceChanges`

Serves the summaries and file comparisons the recorder keeps for live Sessions.

```ts cordis-catalog
/**
 * Opt a reserved Host-owned delegated Session identity into change recording
 * before activation so its first turn cannot race registration.
 * @param sessionId - delegated Session identity whose working-directory changes are owned by the caller.
 */
track?(sessionId: SessionId): void

/**
 * Remove an identity whose activation failed before a Session was published.
 * @param sessionId - delegated Session identity previously passed to `track`.
 */
untrack?(sessionId: SessionId): void

/**
 * Read the commit captured before tools ran in the current turn.
 * @param sessionId - live author Session.
 * @returns the commit, or undefined when no baseline is available.
 */
reviewBase(sessionId: SessionId): Promise<string | undefined>

/**
 * Compare only the ledger's named writes against the pinned commit before verification.
 * @param sessionId - live author Session.
 * @param baseCommit - full commit id at the start of the first attempt.
 * @param paths - workspace-relative targets of committed file writes.
 * @param signal - cancels the bounded file and instruction reads.
 * @returns scoped text hunks and committed instructions, or undefined without a live repository.
 * @throws when a target cannot be read completely and safely.
 */
freezeReview(sessionId: SessionId, baseCommit: string, paths: readonly string[], signal: AbortSignal): Promise<{ baseCommit: string instructions: Array<{ path: string; content: string }> files: Array<{ path: string; digest: string; diff: Extract<WorkspaceFileDiff, { kind: 'text' }> }> } | undefined>

/**
 * The summary announced by one `workspace/changes` event.
 * @param sessionId - the Session that appended the event.
 * @param seq - the event's sequence number.
 * @returns the summary, or undefined once its Session was disposed or when this Host never recorded it.
 */
summary(sessionId: SessionId, seq: number): WorkspaceChangesSummary | undefined

/**
 * Compare one listed file's contents at turn start and turn end.
 * @param sessionId - the Session that appended the event.
 * @param seq - the event's sequence number.
 * @param index - the file's index in the summary's `files`.
 * @param signal - cancels the reads.
 * @returns the comparison, or undefined once its Session was disposed, when this Host never recorded it, or when no file has that index.
 * @throws when a snapshot read fails for a live Session.
 */
diff(sessionId: SessionId, seq: number, index: number, signal: AbortSignal): Promise<WorkspaceFileDiff | undefined>

/**
 * Compare the frozen end tree against a task's commit baseline, including
 * changes from earlier Worker attempts.
 * @param sessionId - the Session that appended the `workspace/changes` event.
 * @param seq - the event's sequence number.
 * @param baseCommit - full commit object id captured when the task began.
 * @param signal - cancels the snapshot reads.
 * @returns the cumulative diff, or undefined when the Session or git snapshot is unavailable.
 * @throws when git or a live snapshot read fails.
 */
compareFromCommit( sessionId: SessionId, seq: number, baseCommit: string, signal: AbortSignal, ): Promise<WorkspaceChangesReviewSnapshot | undefined>
```

Types: [SessionId](core.zh.md)

Source: [`packages/deliverables/workspace-changes/src/types.ts`](../../packages/deliverables/workspace-changes/src/types.ts)
<!-- END GENERATED cordis-surface -->
