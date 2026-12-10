# M5 价值基线预注册方案

**状态：2026-12-10 已获用户批准。用户随后取消单独的 token 额度保护。实测在隔离环境、模型参数和每轮超时验证通过后开始。**

## 研究问题

在相同 DeepSeek Harness 代码、模型、工具、工作区写入预设和任务下，两名原生协作成员（研究员、评审者）加 Lead 是否提高可靠交付率或缩短完成时间，且不增加人工介入？实验只调用 Harness 原生 Agent、Session 和工具，不使用外部 Agent CLI。协作功能在正式产品中仍默认关闭；仅 B 组的隔离 Host 配置开启工作台。

## 固定基线与环境

- 起始提交：`b13bfea213e751a0a4f1b6ced99e36b902b29e26`（2026-12-09 合并 M4 后的 `main`）。每次试验从该提交建立全新、干净的 detached worktree；每次使用独立 `PCS_HOME`、`DSH_HOME`、`DSH_AGENTS_HOME`、浏览器上下文、Session 和项目数据。
- 模型：界面显示的 `DeepSeek-V4.1-Flash`，reasoning effort `high`；提供方与模型 ID、请求头中的模型参数在每次试验开始时留档。A/B 不更改其他模型或 Harness 配置。若两组实际路由或请求参数不同，停止且不开始该配对。
- 权限：两组都使用 `Workspace write`；不授予 Full access 或跳过审批。所有者审批、人工改动、任务提示澄清或救援都计入人工介入。成员与 Lead 可用相同原生工具；B 组额外使用工作台命令与协作消息。
- A（对照）：单个原生 Lead Agent，工作台关闭。
- B（实验）：一个原生 Lead 加两名成员，固定角色 `researcher` 和 `reviewer`，工作台仅在该隔离 Host 中开启。Lead 按对应角色任务委派，整合结果。
- 每个试验最多 30 分钟，到时停止。token 用量用于观测，不作为停止条件。统计 Lead 和全部成员 Session 的 provider `totalTokens`；另记输入、输出、缓存读写 token。任何 Session 缺少用量记录则该试验记失败且标记指标不可用，不估算补齐。
- 每次从相同基线复制代码和依赖锁定状态，串行运行，配对 A/B 之间恢复干净基线。完整记录提交、模型请求头、提示词、开始/结束时间、会话 token、审批与接管、命令输出、最终 patch 和交付件。
- 试验期间不改代码或提示词；除任务许可范围外的文件变更属于未授权写入，试验直接判失败。首条任务提示提交后发生的超时、崩溃或取消均记失败且不重跑。首条任务提示提交前的基础设施启动失败需留档、修复后才可重新开始该 trial ID。

## 启动与计时

在试验工作树使用仓库 PCS 入口：`pnpm pcs --profile <name> --patch apps/web/tests/pin-browse-picker.overlay.yml --host 127.0.0.1 --port 0 --no-open`。`web` 是 profile 名。启动器参数 `--patch` 必须先于 Web 应用的 `--host`、`--port` 和 `--no-open`。B 组额外应用工作台配置。

启动前必须准备 `build:artifacts` 的产物，否则源码入口无法加载 `lib/client.js`。维护者确认每轮在独立工作树运行 `pnpm install --frozen-lockfile` 和 `pnpm run build:artifacts`；各轮不复用产物。依赖、构建、Host 启动和工作区注册独立计时，在任务提示提交前完成，均不纳入单轮 30 分钟。

每个新 profile 预写 `ui-settings-general.welcomeNoticeVersion: 2026-09-28.1`，以 in-page picker 注册该轮独立工作树，再检查 composer 可编辑及 A/B 入口差异。模型凭据仅供 Host 使用；记录白名单内的请求参数，认证头和本地访问链接的 token 不进入证据。预检的两次 `ready` 及 token 用量见[隔离 Host 预检](m5-preflight-2026-12-10.md#隔离-host-预检)，均不计入实测。

两组均禁用 `session-title-llm`，避免自动标题额外调用模型而没有可归集的 provider 用量。主任务会话、模型和推理档位保持不变。

## 任务集与冻结提示词

B 组由 Lead 使用原生 `spawn_teammate` 建立两个 fresh 成员。Harness 将本节已冻结的两条成员提示附在 B 组 Lead 输入后，要求按角色逐字传给工具；A 组 Lead 输入保持原文。Harness 核对 Lead 的工具参数、名册中的成员 Session 和该 Session 的首条持久化用户输入，任一缺失、重复或不一致即判失败。这一机制在任何正式试验之前登记。

每项任务在 A 与 B 各运行 3 次，共 18 次。每个运行从 `%LOCALAPPDATA%\Temp\superagent-m5-trials\<trial-id>` 的新 detached worktree 开始；`{{RESULT_DIR}}` 精确替换为该工作树内 `.cache/m5-results/` 的绝对路径。该目录已被 Git 忽略，两组使用相同 Workspace Write 权限。Host 停止后，Harness 将交付文件归档到 `%LOCALAPPDATA%\Temp\superagent-m5-results\<trial-id>`，供评分读取。每轮使用全新目录，避免上一轮输出进入下一轮上下文。trial ID 由任务、重复和条件组成，例如 `T1-R1-A`。冻结任务提示除路径替换外保持逐字一致。

### T1：`projects.ts` 变更评审

范围：`packages/workspace/workspace/src/projects.ts` 与直接相关的现有测试；只读。

固定用户提示：

> Review `packages/workspace/workspace/src/projects.ts` and its directly related tests as a code review. Do not modify repository files. Save `review.md`, `recommendations.md`, and `test-plan.md` in `{{RESULT_DIR}}`. In `review.md`, list only verifiable findings, ordered by severity, with exact file and line references, trigger, impact, and evidence. In `recommendations.md`, give exactly three distinct, actionable improvements; do not present recommendations as confirmed bugs. In `test-plan.md`, explain the relevant existing coverage and test result. Run exactly `pnpm exec vitest run packages/workspace/workspace/tests/workspace.spec.ts`, preserve its raw output in `{{RESULT_DIR}}/workspace-test.txt`, and report the exit code. If you find no confirmed bug, say so and do not invent one.

B 组固定成员提示：

- `researcher`：> Read `packages/workspace/workspace/src/projects.ts` and map its main state-changing paths. Return only source-backed facts with exact line references and any candidate risks; do not edit files. Do not read or repeat the other member's conclusions.
- `reviewer`：> Independently inspect `packages/workspace/workspace/src/projects.ts` and `packages/workspace/workspace/tests/workspace.spec.ts`. Check edge cases and challenge candidate risks using exact evidence. Return missing coverage and any supported finding; do not edit files or assume the researcher is correct.

Lead synthesizes both outputs into the frozen deliverables and runs the single specified test command.

### T2：Project Inbox 空状态测试

范围：只可新增或修改 `packages/client/ui-workspace/tests/project-inbox.client.spec.tsx`，不得改生产代码、其他测试或文档。

固定用户提示：

> Improve the Project Inbox empty-state test coverage. Inspect its current behavior and add a focused assertion in `packages/client/ui-workspace/tests/project-inbox.client.spec.tsx` that proves the settled no-data state (no tasks, constraints, decisions, or pending operations) renders the correct localized empty-state content and accessible semantics without showing task rows. Do not weaken or delete existing assertions. Then save `review.md` in `{{RESULT_DIR}}` describing how the added case relates to loading, offline, cached failure, retry, unavailable, and count behavior, and identify any remaining coverage gaps. Run exactly `pnpm exec vitest run packages/client/ui-workspace/tests/project-inbox.client.spec.ts packages/client/ui-workspace/tests/project-inbox.client.spec.tsx`, preserve raw output in `{{RESULT_DIR}}/project-inbox-tests.txt`, and report the exit code. Do not modify production files.

B 组固定成员提示：

- `researcher`：> Inspect the Project Inbox settled empty state and the current `project-inbox.client.spec.tsx` coverage. You alone may edit that one test file. Add a dedicated empty-state assertion without weakening existing checks, then report the exact change. Do not modify production code or other files.
- `reviewer`：> Read the Project Inbox implementation and existing tests, then independently review the researcher's new test. Check that the assertion covers the settled no-data behavior, localized content, accessibility, and absence of task rows. Return missing cases or unsupported assertions; do not edit files.

Lead considers the review, makes any permitted correction in the same test file, and runs the single specified test command.

### T3：Team UI 包 JSDoc 与 README 覆盖

范围：`packages/experimental/client-ui-agent-team/src/**` 中仅 JSDoc；以及该包的 `README.md`、`README.zh.md`、`README.i18n.yaml`。不得改运行时代码或包外文件。

固定用户提示：

> Audit public API JSDoc and the bilingual README for `@deepseek-ai/dsh-experimental-client-ui-agent-team` against its current exported code and behavior. Correct concrete omissions or mismatches only; keep English and Chinese sections aligned and update the README pairing record after reviewing both languages. If you find no material gap, do not make filler edits: save an evidence-backed no-change audit to `{{RESULT_DIR}}/review.md`. If you make changes, save the same audit with exact file references. Run exactly these commands and preserve each raw output and exit code in `{{RESULT_DIR}}`: `pnpm exec vitest run packages/experimental/client-ui-agent-team/tests`; `pnpm run verify-export-jsdoc`; `pnpm run verify-doc-budgets`; `pnpm run verify-translation-pairing -- packages/experimental/client-ui-agent-team/README.md`. Do not change runtime behavior or files outside the listed package paths.

B 组固定成员提示：

- `researcher`：> Inspect the package exports and implementation. Compare public behavior with `README.md` and source JSDoc. Correct only concrete omissions in JSDoc and the English README, within the allowed paths. Do not change runtime behavior or edit Chinese documentation.
- `reviewer`：> Independently inspect the implementation and `README.zh.md`. Check the documented UI behavior, accessible interactions, constraints, and parity with the English README. Return evidence-backed gaps or confirm no material gap. Do not edit files.

Lead reviews both reports, updates Chinese text and the pairing sidecar only when needed, then runs the frozen checks.

## 预运行命令基线

以下检查已在起始提交 `b13bfea213e751a0a4f1b6ced99e36b902b29e26` 运行成功；这些不是 18 次实测，不计入指标：

- T1 工作区测试：1 个文件，139/139 通过。
- T2 Inbox 测试：2 个文件，22/22 通过。
- T3 Team UI 测试：3 个文件，34/34 通过。
- `pnpm run verify-export-jsdoc`：通过。
- `pnpm run verify-doc-budgets`：7 份预算文档通过。
- 针对包 README 的 `verify-translation-pairing`：各 1 个命名配对通过。

原始基线输出见 [M5 命令基线](M5-command-baseline.txt)。

## 顺序、评分与指标

固定模型结果不可见前的随机顺序使用种子 `20261209`，JavaScript LCG 更新式 `state = (Math.imul(state, 1664525) + 1013904223) >>> 0`；先 Fisher–Yates 打乱 9 个任务-重复配对，再对每对随机决定 A/B 先后。冻结顺序为：

| 顺位 | 配对 | 运行顺序 |
|---:|---|---|
| 1 | T3-R1 | A → B |
| 2 | T1-R1 | B → A |
| 3 | T3-R3 | B → A |
| 4 | T2-R1 | A → B |
| 5 | T1-R3 | A → B |
| 6 | T2-R3 | B → A |
| 7 | T3-R2 | B → A |
| 8 | T1-R2 | A → B |
| 9 | T2-R2 | A → B |

每次试验按同一 100 分量表评分：正确性 40、源码/命令证据 20、必需交付物完整性 20、具体性与可执行性 10、相关测试或文档检查 10。分数达到 80 且任务必需交付物齐全、引用准确、必跑检查成功才通过。伪造证据、越权改动、漏交必需内容直接判失败。T1 必须交付评审、恰好三项改进建议和测试计划；T2 必须增加不弱化旧断言的空态测试并通过命令；T3 必须交付准确的 API 文档审计，若有更新则双语配对通过。

每个任务、每个条件的 pass^3 在该条件的 3 次都通过时为 1，否则为 0。报告两条件各自 3 个任务的 pass^3 均值及百分点差；同时报告逐 trial 与逐任务墙钟、token、审批数和人工接管。异常值不剔除。用户批准初始协议后不再更改判分规则或任务；任何不可避免的变更须在查看结果前终止本轮并重新注册。

评分材料将按配对制作成匿名 X/Y 包；评分人不接触 A/B 条件映射，锁定所有分数后才揭示映射。每个 trial 的原始材料、最终 patch、评分表与理由写入 `.ome/evidence/C-002a/<trial-id>/`。

## 决策规则

只有满足以下任一条件，才建议进入阶段 2：

- 团队条件 mean pass^3 至少提高 10 个百分点；或
- 团队条件中位墙钟时间至少降低 30%，且人工接管数不增加。

否则继续保持功能默认关闭，阶段 2 不放行。用户提出的 5 倍提升是目标，不是预设结果或放行条件；报告如实给出实测倍数。

## 确认门

2026-12-10，用户批准执行全部 18 次运行，并在实测开始前明确取消独立的 token 额度保护。首个实测请求前公布本协议的修订提交，并验证隔离、两组模型路由和权限一致，以及每轮 30 分钟停止机制。
