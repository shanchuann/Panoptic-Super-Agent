---
kind: upgrade-guide
description: "PCS Web hides removed project conversations, including saved download addresses and subagent history."
---

# Keep a restorable copy before removing a project

English | [中文](guide.zh.md)

## Change

After upgrading from 0.2.1-rc.3, removing a project withdraws its primary Session and recorded subagent descendants from Web history, search, downloads and activation. Existing raw logs and working files stay on disk. The content-free deletion record includes the affected Session ids. Older receipts without these ids remain unchanged. Re-adding the same directory starts a fresh project.

## Migration

1. Before you upgrade, stop PCS. Keep the previous application, settings and a consistent separate copy of its project data and working files. Leave credentials in their original store. Use the previous version’s supported backup procedure.
2. Open a disposable copy first. With this version, run `pcs --data inspect`, `pcs --data backup <new-directory>` and `pcs --data verify <snapshot>` on a closed home. Save the digest separately. The [launcher instructions](../../../../apps/cli/README.md) cover the included records and supported paths. Run `pcs --data diagnose <new-file>` outside the home. Check the exit status first. If it succeeds, review `projectHistory` and verify unresolved operations before resuming. Readers of older reports must allow this new field. On failure, follow the saved recovery advice and keep the original copy closed.
3. Use the same version for `pcs --data restore <snapshot> <new-home>`. Point `PCS_HOME` at the restored copy. Run `pcs web` and check history, tasks, memory, file versions and the inbox. Stop active work before removing a project. Confirm that other projects remain visible after restarting.
4. If the upgrade fails, close PCS and switch back to the previous application with its matching pre-upgrade data copy. Never open upgraded records with an older reader. Verify working files and unresolved operations before retrying a task.
