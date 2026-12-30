---
kind: upgrade-guide
description: "PCS clears checkpoint approval references in v1 project archives and rejects inconsistent checkpoint links on import."
---

# Import a project with its original evidence

English | [中文](guide.zh.md)

## Change

After 0.2.1-rc.3, `exportProject` and `importProject` clear the `approvals` list in each Run checkpoint. Older archives could carry source approval identifiers. Import also checks the checkpoint against its Run, task, plan revision and recorded artifacts before storing the destination project. An inconsistent archive that previously loaded may now fail with `invalid-reference`. Existing projects and Session logs keep their formats.

## Migration

1. Stop PCS. Keep the previous program and a matching data backup. Preserve the original archive and the source project. Leave model credentials in their current store.
2. Export the source again with `exportProject` when possible. Import into a newly registered empty workspace with `importProject`. If a reference fails, compare it with the source project and its saved versions. Keep the destination empty until the source can be verified. Do not change identifiers to force an import.
3. Reopen the copy with `pnpm pcs web`. Compare tasks, versions and source receipts. Check that the primary Session is new and no source approval can dispatch an operation. The v1 archive omits file contents, Session logs and memory. Keep the originals for those records.
4. If verification fails, close PCS and restore the previous program and matching data in a separate location. Check the source audit before resuming work.
