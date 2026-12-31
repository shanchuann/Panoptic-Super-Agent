# PCS backup, upgrade and rollback

[中文](RECOVERY.zh.md) · [User guide](README.md)

Run the examples in Windows Command Prompt. Inspect the output and exit code after each step. Stop on any nonzero exit or unexpected status. Keep application directories, data homes, snapshots, restored copies and project files separate. Choose fresh destination names. Use isolated projects for rehearsals.

## Before backup

- Note the main conversation, plan revision, tasks, hashes of delivered files, memory sources and unresolved inbox items. Review running tasks and effects with missing receipts. Keep the old application folder and its trusted manifest digest.
- Stop PCS in every terminal using the same home. Wait for shutdown. Allow room for a snapshot and two independent restores. A snapshot includes conversations, attachments, projects, workspaces and local memory. It can contain sensitive material. Protect it on this computer.
- Project folders, application settings, credential stores and external services are outside the backup. Preserve the corresponding project files separately. Workspace records can still point to the original folders. Check the selected locations before opening a restored copy and rehearse writes only in disposable workspaces.
- Older backups can omit memory reviews, consolidation, shares and shadow tables. If preflight rejects a table or its ownership, preserve the original. Do not remove tables by hand. Roll back with the old program and its pre-upgrade snapshot. Keep downloaded totals and evaluation sheets separately.

## Back up with the old application

In the old application directory, select the original data home. It must already exist. The snapshot must not.

```bat
set "PCS_HOME=%LOCALAPPDATA%\PCS-Lab-01"
pcs --data check-install
pcs --data inspect
pcs --data backup "%USERPROFILE%\PCS-Snapshot-01"
pcs --data verify "%USERPROFILE%\PCS-Snapshot-01"
```

Compare `files`, `sessions`, `bytes` and `digest`. Stop on a mismatch and preserve both directories. For format 2, `snapshotBuild` must match the original application's `manifestSha256`. Format 1 only records the release. Check its origin separately. If the old application predates the installation check, use its retained distribution manifest.

## Preview with the new application

In the separate new application directory, run the following commands. Keep `PCS_HOME` outside the snapshot and its `data` directory. The preview does not start models, run project code, modify conversations or publish a new generation.

```bat
pcs --data check-install
pcs --data preflight "%USERPROFILE%\PCS-Snapshot-01"
```

`current` counts current sessions, `migrate` counts successful in-memory transformations and `predecessors` counts retained older generations. An unreadable newest generation blocks preview. Stop on any `unsupported` or `unreadable` sessions, damaged project records, mixed encodings or changed manifests. Check the `storage` counts against the source. `facts` and `excerpts` must match. Missing references, unsupported SQLite layouts or conflicting workspace owners block the upgrade. Check the facts again after restore.

The preview uses the Web default without reading personal settings. Stop if a saved primary Session does not match the directory registered by its workspace. Restore the original project folder before opening a copy. Do not change a Session header or move a generation file.

When `generations.compression` is `none`, the default preview reports `session-encoding`. Use the following preview only for a wholly uncompressed backup. Stop on any other error. For this case replace every `pcs web` launch below with `pcs web --patch examples/session-jsonl.yml`. Use the same setting after restart. Keep each encoding in its own data directory.

```bat
pcs --data preflight "%USERPROFILE%\PCS-Snapshot-01" --session-compression none
```

## Upgrade a copy

Return to the old application directory and restore into a new location outside the current `PCS_HOME`. Format 2 requires the original build even if another one has the same version number.

```bat
pcs --data restore "%USERPROFILE%\PCS-Snapshot-01" "%LOCALAPPDATA%\PCS-Upgrade-01"
```

Compare the result with the snapshot. In the new application directory, select the copy and inventory its data before opening it.

```bat
set "PCS_HOME=%LOCALAPPDATA%\PCS-Upgrade-01"
pcs --data inspect
```

When the digest matches, run `pcs web`. Reconfigure authorized models as needed. Review conversation history, primary Session and task relationships, each delivered version and its sources, memory and pause status, usage, audit entries and unresolved effects. Exercise writes and restart only in isolated workspaces. Verify those operations and rollback separately from the read-only preview.

## Roll back after a failure

1. Stop the new application and affected writes. Retain the failed copy, diagnostics and any new work separately. Never point the old program at an upgraded home or overwrite the original.
2. In the old application directory, check the application and previous snapshot again. Use a separate restore target.
3. Restore with the original build and compare the digest before switching data homes.

```bat
pcs --data verify "%USERPROFILE%\PCS-Snapshot-01"
pcs --data restore "%USERPROFILE%\PCS-Snapshot-01" "%LOCALAPPDATA%\PCS-Rollback-01"
set "PCS_HOME=%LOCALAPPDATA%\PCS-Rollback-01"
pcs --data inspect
```

4. Once the old snapshot matches, start `pcs web` with the old application. Compare the original records, links and files. Reconcile work created after the snapshot separately. Leave uncertain effects blocked.

## Diagnostics and retention

After stopping the host, run `pcs --data diagnose "%USERPROFILE%\PCS-Diagnosis-01.json"`. Choose a new file. The report contains versions, counts, limited categories of recorded failures and recovery advice. It cannot recover evidence that was never saved. Keep conversations, snapshots, browser links, settings and raw logs private.

- For `busy`, check for other hosts or unfinished writes. Leave locks and journals in place.
- For `interrupted` or `snapshot-home`, keep that directory closed. Verify the original and restore to a new location. Keep the completion markers intact.
- For `damaged`, `project-version`, `session-incompatible` or `release-mismatch`, preserve the evidence. Use the matching old build and another verified snapshot.
- Deleting a workspace or forgetting a fact leaves backups intact. Keep at least one known-readable application and snapshot pair until you have checked upgrade and rollback and no longer need the old data. Review expired copies separately under your retention requirements. PCS does not prune these folders.
