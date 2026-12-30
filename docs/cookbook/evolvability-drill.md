# Cookbook: Evolvability drill (X-001)

English | [中文](evolvability-drill.zh.md)

Run the offline X-001 drill to prove that tool, sandbox and memory providers are replaceable through their public seams, that model provider scripts are replaceable by configuration alone, that legacy project and memory data can be read back, upgraded, and rolled back, and that project export formats are accepted or explicitly refused. The drill touches no network, API key, or PCS-stage1 evidence repository; it works in a private OS temporary directory and writes one JSON report.

## Run it

```sh
pnpm exec tsx scripts/x-001-evolvability-drill.ts --out scripts/evidence/x-001-report.json --at 2026-12-30T00:00:00.000Z
pnpm exec vitest run scripts/x-001-evolvability-drill.spec.ts
```

The script exits non-zero and throws when any check fails after writing the report; `--at` fixes `generatedAt` for byte-identical reruns. `--out` overrides the default report path. The report contains `checks` with one boolean per assertion, all drill sections, and `uncoveredSeams`.

## What each drill proves

**Model provider script replacement.** The drill configures one route and model, imports the configured `modelProvider.script` from `scripts/drill/providers/alpha.ts`, runs one request through the real `@deepseek-ai/dsh-llm` runtime, then changes only that script field to `scripts/drill/providers/beta.ts` and runs the same request again. The responses `alpha-script-response` and `beta-script-response` prove the adapter was replaced without editing the LLM runtime; the report records the runtime source SHA-256 before and after the swap.

**Tool provider replacement.** The drill mounts `scripts/drill/providers/tool-alpha.ts` as a Cordis plugin on the unchanged `@deepseek-ai/dsh-tools` registry, reads the catalog through `ctx.tools.schemas()` and system-prompt assembly, executes the shared `drill_echo` tool, and denies one call through the `tools/pre-execute` permission path. It disposes the alpha plugin, mounts `scripts/drill/providers/tool-beta.ts` at the same seam, and repeats the catalog, execution, and refusal checks. The report records the tool lists (`drill_alpha_only`/`drill_echo` versus `drill_beta_only`/`drill_echo`), `alpha:one` and `beta:one` responses, the denial message, and the tool-registry source SHA-256 before and after.

**Sandbox provider replacement.** The drill loads the real `LocalSandboxProvider` configured with a deterministic `runnerCommand` and, separately, a replacement `SandboxProvider` implementation from `scripts/drill/providers/sandbox-beta.ts`. Each provider is mounted under the unchanged `SandboxPwshExecutor` consumer, which confines a real pwsh command; the child prints the provider tag passed by the runner. The consumer reports `workspace-write`, `full` enforcement for the local provider and `partial` for the replacement, proving the provider declared its own enforcement facts. The report records both responses and the sandbox-service and consumer source SHA-256 before and after.

**Memory backend replacement.** The drill seeds thirteen facts through the real `@deepseek-ai/dsh-memory` service on the JSON storage backend, pins one fact, and measures Recall@8. It exports the facts with `exportFacts`, boots a fresh SQLite backend, re-remembers the exported summaries, quotes, kinds, and pins, verifies the exported and rebuilt counts, and measures Recall@8 again. The report records both scores and a drop threshold of 5 percentage points; a default-config host also proves automatic injection stays off and `context()` stays empty. The memory-service source SHA-256 stays unchanged.

**Project and memory data upgrade and rollback.** The drill seeds JSON storage with old-shaped records: a workspace global without the later archive and pin sets, a bare v1 project record without the local wrapper or operation ledger, and a memory fact with only the originally required fields. It then boots the real storage, domain, workspace, and memory services, reads all three records, and performs one audited project write and one new memory fact. After shutdown it verifies the upgraded files, restores the pre-upgrade copies from its own backup, boots again, and verifies the original audit count, fact count, and workspace record are back. The report exposes the readback booleans, upgraded counts, and restored counts.

**Export compatibility.** The drill exports the current v1 project metadata archive and imports it into a fresh workspace, imports a minimal legacy v1 metadata archive whose later arrays are omitted, exports a `pcs.project-history` v1 file, decodes it, imports it into another fresh workspace, and checks the imported audit entry. It then builds an otherwise-valid envelope with `version: 2` (and a recomputed payload digest) plus a legacy format name, and expects both to be refused with `ProjectCommandError` (`PROJECT_COMMAND_REJECTED`, reason `invalid-history`) while leaving the rejected destination empty. The report records the accepted versions, import audit count, refusal reason and message, and destination check.

## Upgrade and rollback procedure

1. Add or update the seam contract and its automated test before changing a provider or data shape.
2. Snapshot the durable files or database before the upgrade; keep the snapshot outside the live root.
3. Run this drill plus the seam's own tests against the current source build.
4. Apply the configuration or provider change behind a flag; observe it before making it the default.
5. Verify the upgraded readback and keep the report with the change.
6. To roll back, disable the flag, stop the process, restore the snapshot over the live root, and rerun the legacy readback checks. Never merge old and new generations in place.

## Explicit non-goals

This drill covers tool, sandbox, model and memory provider replacement, legacy project and memory data upgrade with rollback, and v1 export acceptance with explicit refusal of unknown versions and legacy format names. `uncoveredSeams` in the report and the [extensibility design](../../.ome/design/extensibility.md) list the remaining gaps: coordination strategy registration (no strategy-provider seam exists yet), a new MCP server drill (no offline MCP transport fixture is wired into this drill), remote-control pairing and audit (no authenticated pairing host service exists as a product seam), recorded-session replay with pass^k A/B comparison (the snapshot harness is a separate vitest configuration, and deterministic replay is not real pass^k evidence), and a schema-version bump migration of a released generation (legacy v1 readback is covered, but no released generation or schema bump is declared to migrate).
