---
kind: upgrade-guide
description: "Repository skills now use pcs- names, so saved dsh- skill commands no longer load them."
---

# Update repository skill commands

English | [中文](guide.zh.md)

## Change

When you upgrade this checkout from v0.2.1-rc.3, the 18 workspace skills below change names and directories. PCS treats an unmatched slash command such as `/dsh-translate-docs` as ordinary text. Saved sessions, project data, provider settings and package names stay unchanged.

## Migration

1. Update saved prompts, shortcuts and automation with the names below. Keep the slash in user commands. For example, use `/pcs-translate-docs` for the extended translation workflow, which requires an explicit user request.
2. Update paths under `.agents/skills/` to the new directory names. Keep the entry filename `SKILL.md`. Only the model can invoke `pcs-pr-description`, so use its name without a slash in agent instructions.
3. Reopen the workspace in PCS and check the skill list for `pcs-code-review`. Send `/pcs-code-review` with a review request and check that PCS loads the review instructions.

| Previous name | Current name |
| --- | --- |
| `dsh-archive-agent-notes` | `pcs-archive-agent-notes` |
| `dsh-ci-test-reliability` | `pcs-ci-test-reliability` |
| `dsh-client-ui-ux` | `pcs-client-ui-ux` |
| `dsh-code-review` | `pcs-code-review` |
| `dsh-create-upgrade-guide` | `pcs-create-upgrade-guide` |
| `dsh-doc` | `pcs-doc` |
| `dsh-error-handling` | `pcs-error-handling` |
| `dsh-find-simplifications` | `pcs-find-simplifications` |
| `dsh-merging-stacked-prs` | `pcs-merging-stacked-prs` |
| `dsh-official-plugin-artwork` | `pcs-official-plugin-artwork` |
| `dsh-pr-description` | `pcs-pr-description` |
| `dsh-pre-push-checks` | `pcs-pre-push-checks` |
| `dsh-prose-standard` | `pcs-prose-standard` |
| `dsh-responsive-ui` | `pcs-responsive-ui` |
| `dsh-session-projection` | `pcs-session-projection` |
| `dsh-speed-up-perf` | `pcs-speed-up-perf` |
| `dsh-translate-docs` | `pcs-translate-docs` |
| `dsh-trim-cot-leakage` | `pcs-trim-cot-leakage` |
