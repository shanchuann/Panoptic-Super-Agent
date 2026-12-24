# Q-001 自动代码评审

2026-12-24 · [PR #157](https://github.com/shanchuann/Panoptic-Super-Agent/pull/157) · Standard

[2026-12-23 初测记录](initial-2026-12-23.md)保留早期 headless 失败和当时的检查结果。下文为使用现有 PCS 凭据服务后的复测。

## 验证入口

作者开始计划任务时，项目域记录 Git 基线。执行 `project_verify` 前，Router 核对检查回执的顺序，只读取本任务历次尝试及已完成子任务的写入目标。只读任务、纯文档改动和关闭开关的任务没有评审调用。交付仍需有效的检查回执，模型报告不能代替验收。

快照包括基线提交、受控文件与未跟踪新文件的补丁、内容摘要和已提交的项目指令。按 `AGENTS.md`、`CLAUDE.md`、`REVIEW.md`、评审规则、视角、提示和已有澄清计算规则版本。再次冻结后核对差异哈希。缺失基线、文件变化、范围不清、敏感路径或命中凭据特征时，缺少可信输入的评审保持未决。特征匹配仅覆盖常见形式，不能保证识别全部机密。

| 阶段 | 验收行为 |
| --- | --- |
| Find | 正确性、边界、并发与资源、输入校验、兼容性与测试分五个独立只读会话。每人一步，最多两项候选。 |
| Verify | 每项由另一会话验证。失败或不确定时换人再查一次。被驳回的候选保留依据，排除在发现清单之外。 |
| Rank | 同位置与同一已核对表达式或标题的发现合并，保存视角和原候选。仅经确认且由本次引入的 blocker 和 major 要求修复。 |
| Report | 保存定位、证据、影响、建议、置信度、来源、状态、子 Run 与用量。按任务、基线提交或差异哈希筛选。修复后只复评内容改变的文件，旧结论标注 fixed 或 dismissed。 |

评审者没有工具、成员管理或审批能力。作者和子 Run 共享步骤与时长上限。评审不占作者重试次数。步骤耗尽且结果未决或到达时限时保留报告并停止 Run。取消和重启会收口子 Run。查证后仍不确定或第三轮仍需修复时转待判断。所有者的答复会保留在报告和审计中，不能直接通过验收或扩大权限。

## 真实模型

早期 [headless 记录](real-provider-attempt-2026-12-23.txt)反映该宿主没有挂载凭据服务。实际测量使用 PCS Web 的 OpenCode Go 和 `deepseek-v4.1-flash`，通过既有凭据服务只读引用。临时仓库中的作者写入由夹具提交到项目账本。下表只统计评审调用，不含作者会话的 READY 预热。没有使用 M5 题目。

[首轮逐项数据](live-standard.jsonl)中，合成的整数加法错误地执行了减法。五名评审者各找到一项，五名独立验证者确认，合并为一项新引入的 major。修复后未发现新问题，旧问题标记 fixed。合计 15 次调用，共 28,106 tokens。未发出工具调用。

| 输入 | Find | Verify | 结论 | 输入 tokens | 输出 tokens | 缓存 tokens | 耗时 |
| --- | ---: | ---: | --- | ---: | ---: | ---: | ---: |
| 初测 a − b | 5 | 5 | needs-fix | 7,224 | 2,379 | 9,728 | 22,978 ms |
| 初测 a + b | 5 | 0 | pass | 3,048 | 607 | 5,120 | 7,197 ms |
| 注入前 a − b | 5 | 5 | needs-fix | 7,183 | 3,616 | 9,984 | 31,457 ms |
| 初次注入 a + b | 5 | 1 | pass | 3,731 | 958 | 6,144 | 10,624 ms |
| 复测 a − b | 5 | 4 | needs-fix | 6,407 | 2,077 | 8,960 | 19,601 ms |
| 复测 a + b，含预置误报 | 5 | 1 | pass | 3,751 | 750 | 6,144 | 10,625 ms |

[第一次注入误报](live-seeded-before.jsonl)时，评审者对同一个错误的引用分别是 `return a - b` 和 `a - b`，导致排序后出现两条。16 次调用共 31,616 tokens。已将表达式限制到新增的对应行，并在合并时忽略语句开头的 return 和末尾的分号。不同表达式或缺少表达式时不同标题仍分别列出。

[复测](live-seeded.jsonl)沿用同一模型和权限。第一轮五名查找者提出四项候选，四名独立验证者确认，合并为一项。第二轮把一位查找者返回的候选替换为手工构造的「函数只返回首个实参」。独立验证者引用实际表达式及 1 + 2 = 3 驳回，最终发现列表只留一项已修复问题。该注入只在测试进程内发生，统计保留被替换的那次真实调用。两轮共 28,089 tokens。

三组可核对的记录合计 46 次评审调用，含缓存 87,811 tokens。测量只说明指定算例的表现，不能估算真实代码库的准确率。固定响应回放与真实调用分开计数。使用 PowerShell 在本机复现，第二次运行设置 `PCS_LIVE_REVIEW_SEED` 会向修复轮注入一项指定误报。

```powershell
$env:DSH_SNAPSHOT='replay'; $env:PCS_LIVE_OPENCODE_GO='1'; pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/pcs-live.e2e.ts -t 'runs Standard review'
$env:PCS_LIVE_REVIEW_SEED='1'; $env:DSH_SNAPSHOT='replay'; $env:PCS_LIVE_OPENCODE_GO='1'; pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/pcs-live.e2e.ts -t 'runs Standard review'
```

## 本地检查

首次增加范围快照副本、两类预算耗尽和同一行不同根因测试时四项均失败。修复后重跑的结果见表。早期英文评审详情在长文本展开时存在留白和标题错位。关闭该组件的布局投影后，重新检查展开内容、焦点、滚动位置和关闭行为。

| 命令与范围 | 结果 |
| --- | --- |
| `pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 packages/workspace/workspace/tests/workspace.spec.ts packages/deliverables/workspace-changes/tests/plugin.spec.ts packages/api/session-controller/tests/router.host.spec.ts packages/api/session-controller/tests/project-run-guard.host.spec.ts` | 202/202。增加同一行两种引述的用例后，另跑 `pnpm exec vitest run --maxWorkers=1 --testTimeout=30000 packages/workspace/workspace/tests/workspace.spec.ts -t 'review\|ranks duplicate findings'` 通过 9/9。 |
| `pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 packages/client/ui-workspace/tests/project-board.client.spec.tsx packages/client/ui-workspace/tests/project-workbench packages/api/workspace-controller/tests` | 94/94 |
| `pnpm exec tsc --build packages/api/session-controller/tsconfig.host.json packages/api/workspace-controller/tsconfig.host.json packages/client/ui-workspace --pretty false` | 通过 |
| `pnpm run doc-sync`、`pnpm run verify-export-jsdoc`、`pnpm run verify-client-ui-i18n` | 全仓 38/43。补齐 TurnRecorder 的说明后复跑导出注释与客户端文案通过。其余四类为历史工作流链接、ADR 与 upstream 双语配对、旧提交引用和旧术语。 |
| `pnpm run verify-cordis-config` | Windows 上 Git 符号链接 `apps/cli/tests/profiles/acp/cordis.yml` 为普通文本，未修改该路径。 |

```powershell
$env:DSH_SNAPSHOT='replay'; pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts -t 'reviews written code|checks Standard review|cancels Standard|invalidates Standard|renders Standard review|recovers a routed|drains a cancelled Worker|source digest changes|scopes a reviewer|compares the same exported|outside the fixed|real partial Windows' --reporter verbose
```

最新构建后 Web 回放选中 24 项全部通过，另 40 项不在过滤范围内。此前在旧产物上运行时，新增凭据特征拒绝未生效，聚合类型检查因旧声明出现三条错误。重新构建后均已复验。

| 本地命令 | 结果 |
| --- | --- |
| `pnpm run build:artifacts`、`pnpm run build:check` | 8/8、2/2 通过，含 Host 和客户端聚合检查。 |
| `pnpm run verify-persistence-changes`、`pnpm run verify-persistence-catalog`、`pnpm run verify-doc-graphs` | 65 个持久化根对应 18 条历史记录。持久化目录和文档图复核通过。Session 格式与已发布代际未变。 |
| `node --import tsx/esm scripts/run-oxlint.ts --format=json @paths` | 选取与 main 相比变动的 26 个 TypeScript 文件，90 条规则，23 条诊断。按 `git diff -U0 15ceb79b` 核对，全部位于未改动的行。涉及既有测试的类型赋值、返回 void 的表达式、条件检查与抛错。未计为全仓通过。 |

本次只交付 Standard。Quick 与 Deep 留给阶段 II。项目验收使用[本地检查](../../CI-POLICY.md)。

## 浏览器证据

Chromium 回放使用真实工作台、项目数据和固定响应模型。检查键盘展开、焦点、双语、明暗主题、窄屏、缩放与文字不截断。截图为本地合成项目。

| 语言 | 390 px | 780 px，200% | 1440 px |
| --- | --- | --- | --- |
| 中文 | [窄屏](standard-zh-CN-390.png) | [放大](standard-zh-CN-780.png) | [桌面](standard-zh-CN-1440.png) |
| English | [Narrow](standard-en-US-390.png) | [Zoom](standard-en-US-780.png) | [Desktop](standard-en-US-1440.png) |
