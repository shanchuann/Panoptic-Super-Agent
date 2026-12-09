# M4 收口后的 doc-sync 复验摘要

日期：2026-12-09。命令：`$env:DSH_GATE_CONCURRENCY='2'; pnpm run doc-sync`。运行时长：188.88 秒。

结果：36 项通过、7 项失败、0 项跳过，退出码 1。新增的 C-002c 验收交叉表、PLAN、STATUS、HANDOFF 与 M4 证据链接通过本轮文档预算、CLI help reference、文档站点等对应检查；本轮未出现指向这些新增链接的 Markdown 错误。

失败门禁：

- `verify-md-links`：既有 `.agents/notes`、`docs/upstream`、`docs/testing` 和 SSH helper README 的失效引用。
- `verify-translation-pairing`：ADR-0001 至 ADR-0010 缺少双语配对；`docs/upstream/README.i18n.yaml` 的既有段落确认过期。
- `verify-config-catalog`：`docs/config-catalog.md` 与 `.zh.md` 生成物过期。
- `verify-persistence-catalog`：持久化目录生成物过期。
- `verify-persistence-changes`：`docs/persistence-schema.json` 过期。
- `verify-repository-references`：历史状态/证据记录中的提交哈希引用。
- `verify-concrete-terms`：既有设计、研究与旧日志中的术语问题。

这些失败触及仓库其他历史材料或生成目录，不属于 C-002c 的写域；本轮不改这些无关内容。完整单次实时输出在本次工具会话中记录，上一轮 39/4 运行的原始输出仍见 [m4-doc-sync-retry-2.txt](m4-doc-sync-retry-2.txt)。
