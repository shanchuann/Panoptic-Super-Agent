---
kind: upgrade-guide
description: "PCS Web requires a new decision for interrupted operations and expires member file grants when the Host restarts."
---

# Resume a project with current permissions

English | [中文](guide.zh.md)

## Change

After 0.2.1-rc.3, a saved approval in PCS Web remains available for inspection. It cannot authorize a second operation or a different review. The Host checks the current tool, arguments, destination, task and Run at dispatch, including for an inner PTC call. A member’s repeated file access ends when the Host restarts, the Run expires or ends, or the member’s permission preset changes. The original audit survives these transitions. Existing project files and Session logs keep their formats.

## Migration

1. Before upgrading, stop PCS and keep a restorable copy of the program, profile settings and matching project data. Leave credentials in their existing store.
2. Start `pnpm pcs web` and open the project inbox. Compare outstanding operations with the destination and saved receipts. If the outcome is unknown, inspect it and submit findings for owner review with `project_review_operation`. Keep it blocked until the result can be established. Do not resubmit a write to discover whether it succeeded.
3. For an active member task, confirm the current assignee and Run in the workbench. Grant the exact workspace-relative file again only if the task still requires it. Review any changed destination or revised plan separately.
4. Reopen the project and verify the previous artifacts and audit. Confirm that an old prompt cannot dispatch a new operation. If the upgrade fails, close PCS, restore the prior program and its matching snapshot in a separate location, and reconcile outstanding effects before continuing.
