---
kind: upgrade-guide
description: "Earlier PCS builds cannot safely reopen projects with imported history or paused memory, and packaged snapshots require their creating build."
---

# Preserve local projects before changing builds

English | [中文](guide.zh.md)

## Change

After 0.2.1-rc.3, importing a read-only history or pausing project memory in `pcs web` stores the active record inside a versioned `pcs.project-local` envelope. A reader that only recognizes the earlier flat project record rejects the new shape. Flat projects remain readable. The Session format version is unchanged. Optional SQLite tables store reviews, consolidation, shares, shadow observations and cutoff comparisons. Earlier single-table previews can reject newer snapshots. The new preview accepts backups with only the facts table.

The self-contained Windows application writes snapshot format 2. Restore checks the creating application's manifest digest as well as its release. Earlier format 1 snapshots remain readable and require the original release. A project history file is a read-only reference, separate from a snapshot of the data home.

Local report decisions use the existing v1 artifact and audit fields. The candidate, verified, delivered and rejected versions point to a source draft. Earlier readers that require a separate tool call for every version can refuse those histories. Keep the current application with the history. To return to an earlier build, restore its pre-upgrade snapshot.

## Migration

1. Stop the old host. Preserve its application folder, project folders and original `PCS_HOME`. Use `pcs --data backup <new-directory>` and `pcs --data verify <snapshot>`. Keep provider settings and credentials in their existing stores.
2. From the new application run `pcs --data preflight <snapshot>`. Stop on unreadable generations or a mismatch between the primary Session directory and its workspace. Check that the source digest matches the verified snapshot. The preview now stops on a compression mismatch. If `generations.compression` is `none`, rerun with `--session-compression none` and use `pcs web --patch examples/session-jsonl.yml` for every launch of the restored copy. Keep the original generation files unchanged.
3. From the original build run `pcs --data restore <snapshot> <new-home>`. Set `PCS_HOME` to the restored copy before starting the new `pcs web`. Check the stored workspace paths before approving writes. Reconnect only authorized providers at their original endpoints.
4. Reopen a task and compare its plan, versions, sources and receipts. Under Project data, check the imported history separately from current memory. Confirm the pause setting survives a restart. If you use shadow observation, verify dates in Manage project memory and check that automatic injection stays off. If anything differs, stop the host and restore the previous snapshot into a different empty location using the original application. Never open an upgraded copy with the old program.
