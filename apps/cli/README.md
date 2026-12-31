# `@deepseek-ai/dsh`

English | [中文](README.zh.md)

The `pcs` command is the sole supported Node application launcher: profiles are ordered stacks of plugin-bundle patch layers under the user's own overrides. SDK and ACP are profiles, not separate public bins. The Python runtime wheel packages this same command; the SDK defaults to `sdk`, and the minimal example selects `sdk-minimal`. [`src/args.ts`](src/args.ts) owns the command grammar, and [`src/run-cli.ts`](src/run-cli.ts) loads only the selected runner. Invalid commands, options from another mode, and fatal configuration or boot failures exit nonzero.

## Entry modes

Run `pcs` or `pnpm pcs` to open the PCS Web workspace. The legacy `pcs workbench` command opens the same Web profile and uses the same `PCS_HOME` (default `~/.pcs`). Use `--profile` for an explicit profile. For a new shipped profile, a plain help request such as `pnpm pcs acp --help` uses a temporary directory. The launcher removes it during shutdown or on Node exit if shutdown times out. Patches and explicit initialization follow normal startup.

| Command | Purpose |
|---|---|
| `pcs <name>` / `pcs --profile <name>` | Boot the named profile under `$PCS_HOME/profiles/<name>`. |
| `pcs --profile <name> --from-default-profile <template>` | Replace a custom profile with a fresh copy of a shipped template, then boot it. |
| `pcs --profile acp` | Serve automation clients over ACP stdio until disconnect. |
| `pcs --profile headless "job"` | Run one fresh persisted session, print the final answer, and exit. |
| `pcs --profile sdk` | Serve SDK clients over JSON-RPC stdio until shutdown or disconnect. |
| `pcs --profile sdk-minimal` | Serve SDK clients with the standalone minimal agent tree. |
| `pcs web` | Boot the Web profile. |
| `pcs plugin --profile <name> <pnpm args>` | Manage a profile's plugins by forwarding to pnpm in the profile directory. |

The invoking directory is the default workspace root. The `web`, `headless`, `sdk`, `sdk-minimal`, and `acp` profiles auto-initialize on first use from shipped templates. Create or reset another profile at a non-shipped name with `--from-default-profile`, or initialize a base-backed profile through `pcs plugin`. The `desktop` name is reserved for the Electron-owned profile, so the CLI rejects boot and config-dump requests for it. The npm CLI also rejects its plugin-management requests; the [Desktop-installed command](../desktop/README.md#bundled-command-runtime) can manage the initialized Desktop profile using that installation’s runtime.

Stop every PCS process that uses this home. Run `pcs --data inspect`, then `pcs --data backup <new-directory>` outside `PCS_HOME`. Compare the reported digest with `pcs --data verify <snapshot>`. Keep that digest separately. The copy includes local Session generations, workspace and project records, explicit memory and supported attachments. It may contain private history, including retained logs of removed projects. Protect it like the original. Keep working files separately. Profiles, credentials and settings stores are excluded. Custom storage roots require a separate backup. Keep a verified pre-upgrade copy and the last known good backup in separate locations until you have tested the new release and completed a restore. PCS does not rotate these copies.

Run `pcs --data restore <snapshot> <new-home>` with the same release. Use an absent directory outside the current home and the snapshot. Point `PCS_HOME` at that new directory and run `pcs web`. PCS refuses to start in the snapshot or its `data` directory. Reconfigure approved model references. Check project paths, the inbox and the last saved results before allowing any new write. Restore preserves the original workspace paths. The digest checks byte integrity. Check the origin of a snapshot and application compatibility separately.

After closing PCS, run `pcs --data diagnose <new-file>` outside the home. The JSON file contains release and platform details, counts and fixed recovery advice. It excludes paths, names, message text, credentials and file digests. Check the exit status. A nonzero exit means the check failed. Leave an interrupted restore closed and restore the verified snapshot to another new directory.

`ready` describes a completed scan. Check `projectHistory` for historical failures, including those since resolved. Inspect the Inbox before taking action. Never repeat an operation with an unknown result. The scan counts saved model request failures, test failures and refusals, denied Worker calls, declined plans, run limits and interruptions, unresolved operations and failed file writes. A missing record cannot establish whether an operation ran. `no-project-data` means no supported project document was found.

A successful preflight includes `storage` counts for the workspace, project, audit, artifacts and memory. Compare `facts` with `excerpts`. A missing source or incompatible record stops the preview without printing its contents.

Use `pcs --data shadow-summary <report>` for coverage, `pcs --data shadow-template <report> <new-file>` for a blank sheet and `pcs --data shadow-compare <report> <sheet>` for [threshold review](../../packages/workspace/memory/README.md). Supply regular files outside the data home, each at most 64 KiB. These operations run without a profile. Incomplete evidence yields a nonzero exit and no recommended threshold.

`pcs --data preflight <snapshot>` verifies the snapshot and reads project records and Session generations without upgrading the source. The default target uses Web storage. For an uncompressed source, select `--session-compression none` and start the restored copy with `pcs web --patch examples/session-jsonl.yml`. The preview never reads personal profile settings. Stop if the stored encoding or the primary Session directory differs from the target. A backup from a Windows Web package also identifies its build manifest. Use that exact build for restore.

The scan reads diagnostic fields from version 1 project JSON in single-file or per-record storage. Each document must fit the 16 MiB diagnostic limit. Mixed layouts, incompatible versions, malformed diagnostic fields or larger documents stop the scan without partial counts. Streaming backup still works independently. Keep the original home closed and check a copy with the matching release.

Run `pcs --data check-install` in a Windows Web package. Compare the manifest digest with the one saved separately. Each check reads the installed files again, checks the declared launcher and required recovery materials, and parses package and notice records from the verified bytes. A bundled notice supplement must match its package path, digest and review state and include a source reference. `pcs --data example <new-directory>` creates a local exercise. Use `pcs --data check-example <directory>` to check the two CSV inputs without executing project code.

## App arguments

The launcher parses only its own flags and hands everything after them to the booted profile, where any injected app plugin may parse the shared immutable snapshot ([`dsh-cmdline`](../../packages/boot/cmdline/README.md)). The first token the launcher does not recognize starts the app's arguments:

```sh
pcs --profile web --port 8080       # --port belongs to the web app
pcs --profile tui --resume <id>     # example, assuming the tui profile is installed; --resume belongs to the terminal app
pcs --profile headless "run the tests"
pcs --profile web --help            # the web app's flags, not the launcher's
pcs --help                          # the launcher's own help
```

<a id="profiles"></a>
## Profiles

A profile directory holds a `package.json` (out-of-tree plugin dependencies plus the profile manifest `dsh.profile` with its ordered `bundles` list) and a `cordis.patch.yml` (the user's own patch layer). `dsh-hmr`, when enabled in YAML, watches the profile manifest and both profile and home patch files, then recomposes all layers through one serialized reload. Without HMR, changes apply on restart. Edits arriving during watcher registration use the same nonfatal reload reporting as later edits. [Plugin Manager](../../packages/boot/plugin-manager/README.md) shares package operations and the profile write lock with `pcs plugin`; package updates retain disabled bundle selections. CLI package commands inherit authentication variables and terminal descriptors, including interactive build approval; service calls retain their scrubbed environment and captured diagnostics.

Installation and profile startup enforce the declared `engines.dsh` range, or DSH peer ranges when it is absent, against the same runtime version shown by `pcs --version`. Incompatible plugins require an explicitly acknowledged exact-version exemption. The [plugin manager's compatibility reference](../../packages/boot/plugin-manager/README.md#version-compatibility-and-exemptions) documents `version-exemptions`, `allow-version`, `revoke-version`, persistence, and risks.

The tree composes over an empty root:
- each bundle's patch in `dsh.profile.bundles` order
- then the profile's `cordis.patch.yml`, then the home-level `$PCS_HOME/cordis.patch.yml`
- then `--patch` overlays

Bundles named in `dsh.profile.bundles` resolve from the PCS installation first (`@deepseek-ai/dsh-base`, `@deepseek-ai/dsh-web-app`, `@deepseek-ai/dsh-headless`, `@deepseek-ai/dsh-sdk-app`, `@deepseek-ai/dsh-sdk-minimal`, `@deepseek-ai/dsh-acp-app`), then from the profile's own `node_modules`, where pnpm installs out-of-tree plugins.

Use `--dump-default-config` and `--dump-config` to inspect the composed tree without booting it. `--dump-config-schema` imports the composed tree's declared plugin schemas and prints JSON Schema for entries and patches instead of configuration values; read the [schema-dump safety and scope](reference/README.md#config-schema-dump) before inspecting untrusted plugins.

The [CLI behavior reference](reference/README.md) owns exact layer precedence, flags, shutdown behavior, deployment defaults, and source execution. The [startup and reload failure table](../../packages/boot/app-boot/README.md#startup-and-reload-failures) compares optional and required plugin failures with configuration HMR.

## Optional overlays

`config/examples/` ships opt-in overlays for GitHub review webhooks, memory MCP servers, and runtime Cordis tools. They are never part of a default profile; the [user guides](../../docs/user/guide/index.md) and [developer practice guides](../../docs/user/develop/practice/index.md) own setup and safety instructions.

## Development

ACP profile tests use the [shared profile patch](../../snapshots/acp/escalation-approved/cordis.yml) directly. This works in Windows checkouts without symbolic links. The configuration check resolves its plugins against the CLI test dependencies.

Production runs require built package and frontend artifacts. From the repository root, run `pnpm run build` separately, then use `pnpm pcs <args...>` to run the TypeScript entry and forward every argument; the [source-execution reference](reference/README.md#source-execution) owns the module-resolution contract.

The `@deepseek-ai/dsh/profile-boot` export provides the shared profile lifecycle to the Desktop host. A resolved application profile supplies its own installation anchor for runtime package resolution while retaining the Harness home patch, proxy environment, telemetry switch, patch reload, and bounded shutdown.

Packaged installations call the same `runCli()` entry with their package-manager executable. The Desktop carrier also enables plugin operations for its initialized profile; npm launches omit these options. Installation-owned package environments apply only to plugin package operations; the invoking directory, ordinary profile selection, and agent-shell PATH retain their CLI meanings.

The [Web failure matrix](tests/profiles/web/tests/web-failure-matrix.expected.e2e.ts) runs the built CLI through startup failures and native configuration HMR with `awaitWriteFinish` enabled in `test:expected`. It verifies authenticated HTTP responses, diagnostics, recovery, process exits, and disposal without model API calls; the [startup acceptance](tests/profiles/web/tests/web-best-effort-startup.expected.e2e.ts) also covers the shipped required Web dependencies and port conflicts.
