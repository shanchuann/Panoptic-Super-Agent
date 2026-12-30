# Cookbook: Evolvability drill (X-001)

English | [中文](evolvability-drill.zh.md)

Run the offline X-001 drill to prove that a model provider script is replaceable by configuration alone and that legacy project and memory data can be read back, upgraded, and rolled back. The drill touches no network, API key, or PCS-stage1 evidence repository; it works in a private OS temporary directory and writes one JSON report.

## Run it

```sh
pnpm exec tsx scripts/x-001-evolvability-drill.ts --out scripts/evidence/x-001-report.json --at 2026-12-30T00:00:00.000Z
pnpm exec vitest run scripts/x-001-evolvability-drill.spec.ts
```

The script exits non-zero and throws when any check fails after writing the report; `--at` fixes `generatedAt` for byte-identical reruns. `--out` overrides the default report path. The report contains `checks` with one boolean per assertion, both drill sections, and `uncoveredSeams`.

## What each drill proves

**Model provider script replacement.** The drill configures one route and model, imports the configured `modelProvider.script` from `scripts/drill/providers/alpha.ts`, runs one request through the real `@deepseek-ai/dsh-llm` runtime, then changes only that script field to `scripts/drill/providers/beta.ts` and runs the same request again. The responses `alpha-script-response` and `beta-script-response` prove the adapter was replaced without editing the LLM runtime; the report records the runtime source SHA-256 before and after the swap.

**Project and memory data upgrade and rollback.** The drill seeds JSON storage with old-shaped records: a workspace global without the later archive and pin sets, a bare v1 project record without the local wrapper or operation ledger, and a memory fact with only the originally required fields. It then boots the real storage, domain, workspace, and memory services, reads all three records, and performs one audited project write and one new memory fact. After shutdown it verifies the upgraded files, restores the pre-upgrade copies from its own backup, boots again, and verifies the original audit count, fact count, and workspace record are back. The report exposes the readback booleans, upgraded counts, and restored counts.

## Upgrade and rollback procedure

1. Add or update the seam contract and its automated test before changing a provider or data shape.
2. Snapshot the durable files or database before the upgrade; keep the snapshot outside the live root.
3. Run this drill plus the seam's own tests against the current source build.
4. Apply the configuration or provider change behind a flag; observe it before making it the default.
5. Verify the upgraded readback and keep the report with the change.
6. To roll back, disable the flag, stop the process, restore the snapshot over the live root, and rerun the legacy readback checks. Never merge old and new generations in place.

## Explicit non-goals

The X-001 card lists six seams and five drills. This implementation covers only model provider script replacement and project/memory legacy data upgrade with rollback. `uncoveredSeams` in the report and the [extensibility design](../../.ome/design/extensibility.md) list the remaining gaps: tool provider, sandbox provider, memory backend replacement with recall comparison, coordination strategy, new tool or MCP server, remote control pairing, recorded-session replay and pass^k comparison, old export-package acceptance, and a schema-version bump migration of a released generation.
