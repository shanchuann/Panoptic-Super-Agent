# P-002 主对话问询和计划审阅

在项目主对话输入 `/plan` 和任务说明。模型提问后，直接在输入区选择答案并提交。计划审阅在同一位置等待决定。回答和审阅保存在会话中。文件写入仍受现有权限和项目操作账本约束。

## 验收路径

运行 `DSH_SNAPSHOT=replay pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts -t "answers a project clarification"`。用例用脚本化模型驱动真实浏览器、Host 和临时工作区，避免调用外部模型。

- 问询和计划审阅出现时均没有额外的项目操作审批卡。点选纯文本并提交，后续请求包含该答案。
- 等待审阅时，脚本尚未请求建立项目计划或写入文件。点击批准后脚本提出任务并写入文件。文件内容与约定一致，账本仅有一次已提交的写入。

## 适用范围

此场景验证卡片点击和交互记录。它没有覆盖模型提前写入的情况。正式计划与用户确认的版本绑定、提前写入拦截、过期计划和 PTC 嵌套调用测试列入[下一阶段](../../PLAN.md)。在这些判据通过前，不能将计划模式作为只读权限保证。

## 与工作台合流后的回放

2026-12-12 在 Windows 运行 `pnpm run build`，10 项通过。设置 `DSH_SNAPSHOT=replay`，运行 `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts apps/web/tests/project-board.e2e.ts apps/web/tests/project-inbox.e2e.ts apps/web/tests/project-workbench.e2e.ts`，4 个文件、29 项通过。没有向真实模型提交提示。M5 仍为 0/18。
