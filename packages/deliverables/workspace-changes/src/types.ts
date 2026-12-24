/** Per-turn workspace change summaries, the Session event announcing them, and the Host service serving them with their comparisons. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** One file changed during a turn, with line counts from git or from the whole-file captures around its file-tool edits. */
export interface WorkspaceChangedFile {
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

/** Files changed during one top-level turn, kept on the Host until its Session is disposed. */
export interface WorkspaceChangesSummary {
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

/** One unified-diff hunk with three context lines; every line keeps its `+`, `-`, or space prefix. */
export interface WorkspaceDiffHunk {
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

/** The comparison of one listed file's turn-start and turn-end contents, computed when asked for. */
export type WorkspaceFileDiff =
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

/** Frozen cumulative project diff from one commit to a recorded turn's end tree. */
export interface WorkspaceChangesReviewSnapshot {
  /** Commit selected as the review baseline. */
  baseCommit: string
  /** Git tree id frozen at the end of the recorded turn. */
  endTree: string
  /** Complete changed-file count before the configured listing cap. */
  total: number
  /** Changed files in display order, capped by the recorder's `maxFiles`. */
  files: Array<{ path: string; display: string; diff: WorkspaceFileDiff }>
}

/** Serves the summaries and file comparisons the recorder keeps for live Sessions. */
export interface WorkspaceChanges {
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

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * A completed top-level turn's changed files were summarized; the summary itself stays on the
     * Host and is served by `workspaceChanges.summary` for the event's sequence while the Session
     * lives. The latest event for one turn replaces earlier ones.
     */
    'workspace/changes': { turn: number }
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Per-turn changed-file summaries and comparisons of live Sessions. */
    workspaceChanges: WorkspaceChanges
  }
}
