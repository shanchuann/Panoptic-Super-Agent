# Maintaining the pcs-code-review skill

English | [中文](maintaining-pcs-code-review.zh.md)

Keep [pcs-code-review](../../.agents/skills/pcs-code-review/SKILL.md) focused on repeatable defects in Panoptic Super. Use the [project queue](../../.ome/PLAN.md) to identify the affected user journey.

## Select evidence

Start with a human finding in a merged PR. Check the final diff and reproduce the behavior against the relevant revision. Record the smallest failing case, the affected owner and the observable result. Exclude personal preferences, secrets, raw prompts and unverified reports.

## Choose the owner

Put a mechanically detectable defect in the owning test or gate. Add a review question only when the answer depends on context. For example, check that a task started from the collaboration room uses the same owner approval and execution ledger as the primary conversation. A second task store would break that guarantee even if both views render correctly.

## Verify the change

Review a failing example and a valid example. The new guidance must identify the defect without blocking a lightweight authorized edit. Check the skill name, local links and invocation policy with `pnpm exec vitest run scripts/doc-standard.spec.ts packages/skill/skill-filesystem/tests/skill-filesystem.spec.ts`. Submit the change with evidence through the normal PR process.
