# PCS local Web guide

English | [中文](README.zh.md)

| Companion guide | English | 中文 |
| --- | --- | --- |
| Changes and limits | [Changes](CHANGES.md) | [变更与限制](CHANGES.zh.md) |
| Backup and recovery | [Recovery](RECOVERY.md) | [备份、升级和回退](RECOVERY.zh.md) |
| Seven-day trial | [Trial](TRIAL.md) | [试用记录](TRIAL.zh.md) |

Use this directory on one Windows x64 computer with a single owner. Start with synthetic material in a separate data home. Consult the acceptance record for trial eligibility. A host without full read-only confinement cannot complete mandatory automated code verification.

## Start for the first time

1. Keep the complete folder together, for example at `C:\PCS\current`. Retain the previous version separately. The runtime, browser application and dependencies travel together. Project folders need no package installation.
2. Check `release.json` against a digest obtained from a trusted source. Open Windows Command Prompt in the application directory. The internal check reads each file, verifies the declared launcher and checks the recovery guides, trial template and notices. Keep this directory unchanged during checks and backups. It cannot establish who supplied the package.
3. Set `PCS_HOME` to a fresh data directory. This affects the current shell only. Repeat the assignment in each new shell. The usual default is `.pcs` in the user profile unless an existing compatibility variable selects another location. Keep the application, project folders, data home and snapshots separate.

```bat
set "PCS_HOME=%LOCALAPPDATA%\PCS-Lab-01"
pcs --data check-install
```

Expect `ready` and match the version, revision, `digest` and `manifestSha256` to your records. Stop on a mismatch or nonzero exit and retain your original directory. If `noticeReviews` is positive, see “Changes and limits” above. Run `pcs web` after checking the result. If the browser does not open, stop the host, use `pcs web --no-open` and open the printed loopback address in your local browser. Keep that link private. Press Ctrl+C in the terminal and wait for shutdown before maintaining the data home.

## Configure a model

Under Settings → Models, review existing providers, authorization references, protocols, endpoints and available models. Only test a connection or run a real request if the destination is authorized to receive it. Keep an existing OpenCode Go authorization on its original endpoint. Changing endpoints requires separate authorization. Keep credentials out of project files, examples and conversations.

Manual selection targets the selected conversation. Project settings can map roles to strong, medium and economical tiers. Assigning one model to every tier supplies a single model. Choose an approved model that supports the required tools and image inputs. Check the connection result before saving. On failure keep the previous settings and review the protocol, endpoint and available models. Resolve authentication failures before retrying.

`examples/local.yml` sets file limits only. Try `pcs web --patch examples/local.yml` in a dedicated data home. `examples/roles.yml` illustrates tier mapping with a reserved address. Never give it credentials. `examples/sandbox.yml` illustrates read-only execution and per-action approval. The host must support enforcement. `examples/session-jsonl.yml` is for verified uncompressed Session backups. Match the preview and every subsequent launch to the original storage mode. Examples are inactive until explicitly applied. Only load trusted local configuration.

## Reconcile two sources

In the application directory, use a new destination under an existing parent. Each command operates on fixed sample files without contacting a model.

```bat
pcs --data example "%USERPROFILE%\PCS-Sample-01"
pcs --data check-example "%USERPROFILE%\PCS-Sample-01"
```

- Under Workspaces choose New workspace and select the sample folder. The brief permits only `counts.csv` and `queue.csv`. Keep the materials on this machine. Use a conversation only with a local model and tools that respect this requirement. Otherwise stop at the offline calculation.
- Describe the goal, exclusions and acceptance criteria. Request a balance for each batch with file names and row numbers. Processing times are unknown. Answer clarification questions and approve the reviewed plan revision. File writes, commands and external transfers require their own authority.
- Request `report.md`. Approve only that write inside the selected project. Check rows 2 and 3 of both tables. Batch A has 80 received, 76 completed and 4 waiting. Batch B has 40 received, 38 completed and 2 waiting. Both excluded counts and both differences must be zero. Compare the source hashes with the calculation output.
- Ask for a revision adding the completion rate while retaining the first draft. The ratio is 114 completed out of 120 received, or 95%. Open the task on the board, compare evidence, reviews, versions and hashes before delivery. Check the report's claims and citations independently of the input calculation.
- Ask PCS to register each draft, read the complete revised `report.md` after registration, and use that read to verify the writing task. Finish all steps in the approved plan. Local delivery requires a complete read of the latest report in the primary conversation, an unchanged file and no pending operations. This flow accepts `.md`, `.txt` and `.rst` reports. Code tasks still need their own test receipts.
- Open **Board**, select the writing task and choose **View version 2**. Check the text against both sources. Choose **Submit as candidate**. Open version 3 and choose **Verify this version**. Open version 4, choose **Deliver locally** and then **Confirm delivery**. Open version 5 and compare its digest with version 2. Versions 3 through 5 preserve the revised text with different statuses. No file is sent or rewritten. To reject a version, confirm rejection and request revised text in the conversation.
- If a reply is missing, check **Inbox** and the latest board version before doing anything else. Open the version and choose **Mark as checked** to dismiss a confirmed receipt. This action does not deliver the report again. If there is no receipt, check the original conversation and file before deciding how to proceed.

## Work, recovery and export

For a controlled code change, specify the allowed file and verification method. Review the diff, Standard findings, independent checks and verdict against that exact change. Repeat review after edits. An approved test needs full confinement, successful exit and a matching receipt. Keep refusals, cancellations, timeouts, nonzero exits and unknown outcomes visible.

Open a task from the graph or board. Follow the inbox for owner decisions, denied requests and missing receipts. Reconcile existing files, records and receipts first. Leave uncertain effects blocked. Enter the collaboration room on demand. Choose Exit to return and check outstanding work.

Select the project in Workspaces and open Project data. View model usage shows roles, timings, actual requests, failures, route decisions and missing counters. Manage project memory shows saved source excerpts and controls for pinning, pausing and forgetting. Pausing retains existing facts and blocks live project export. Forgetting leaves the original conversation, exported files and snapshots intact.

Export the current project to a read-only history file. It includes plans, decisions, tasks, runs, reviews, audit entries, verifiable text versions and confirmed facts. Default limits are 1 MiB per text version and 4 MiB per file. A local edit also needs a complete saved tool result within 64 KiB. If unavailable, keep a full backup and a separate copy of your working files. Protect the downloaded file. Resolve sensitive material, unsettled operations or missing evidence in the source project before retrying.

Import a trusted file, review the preview and select an empty workspace without an existing project. Confirm the destination. Its new primary conversation remains independent. Old evidence is for inspection only. It grants no authority, injects no facts and writes no project files. After a disconnect check the destination or inbox before taking another action. Download the imported history or confirm its removal separately. To restore a whole data home, follow “Backup and recovery” above.

Stop tasks and check the backup before deleting a project. Select the project on the bookshelf and choose Delete project; confirm the name, folder and what is kept. Plans, tasks, artifact records, the imported copy and memories are removed. The folder and stored conversations remain; the main conversation and its children are hidden. Deleting is refused while tasks are running. The bookshelf reports the result. To restore a removed project's verifiable history, import its exported file into an empty workspace without a project in Project data; to restore the whole data home follow Backup and recovery. Retain original materials, downloads and backups separately.

## Compare memory cutoffs without automatic recall

Start `pcs web --patch examples/memory-shadow.yml` from this package. This enables project memory and shadow observation with automatic injection off. The owner can still search explicitly. Open **Workspaces → Project data → Manage project memory** and expand the last seven days. Each date follows the Host time zone. Empty dates count as gaps. The comparison uses the same requests at different cutoffs. Older observations without a matching policy only count toward daily totals.

Choose **Download latest totals** and keep the original JSON outside the application and data home. The file contains counts, UTF-8 sizes and a policy summary. It omits queries, excerpts, project names and record identifiers. Pausing memory also stops the download. Each input can be up to 64 KiB. The following commands use Windows Command Prompt with the downloaded report saved as `%USERPROFILE%\shadow.json`.

```bat
pcs --data shadow-summary "%USERPROFILE%\shadow.json"
pcs --data shadow-template "%USERPROFILE%\shadow.json" "%USERPROFILE%\evaluation.json"
```

The template creates a new file. Keep the report bytes unchanged. Confirm real use only after observing at least seven actual calendar days. Enter the SHA-256 of the independent evaluation set, the agreed penalties `lambda` and `mu`, and results for the same tasks at each cutoff. Supply task counts, successful tasks, measured injected tokens, reviewed and outdated facts, checked pairs and conflicts. Keep the underlying evidence for review. The tool checks the binding to the download. It cannot certify the supplied labels or the real use behind them.

```bat
pcs --data shadow-compare "%USERPROFILE%\shadow.json" "%USERPROFILE%\evaluation.json"
```

Each score is the task pass rate minus `lambda` times mean injected tokens minus `mu` times the outdated fact rate. Review conflicts separately. Incomplete measurements or missing dates produce a nonzero exit. `owner-review` lists tied candidates for review. The commands never enable injection or change the running project. Restart without the patch to stop shadow observation under the default settings.
