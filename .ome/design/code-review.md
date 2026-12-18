# 自动代码评审（Auto Code Review）

> 状态：设计草案，2026-12-18。上位：[DESIGN.md](../DESIGN.md) v2.0、[super-agent.md](super-agent.md)。对应 DEC-44、DEC-45、DEC-46。
> 一句话：每次代码改动完成后，由独立、只读的 Reviewer 对变更集自动评审；拿不准的进收件箱，由用户判断。

## 0. 参考与边界

以 Claude Code 的代码评审为参照并直接接入它的本地 `/code-review`（别名 `/review`）：在会话中检查当前分支的改动，按严重度给出带文件与行号证据的发现，并且能在无头模式 `claude -p` 中运行。见 [Claude Code 本地代码评审](https://code.claude.com/docs/en/code-review-local)。

Claude Code 还有一个托管服务 Code Review，自动评审每个 GitHub PR；它要求 Team 或 Enterprise 计划并安装 GitHub App。属于外部集成，本方案不使用，随 GitHub 接入一起暂缓；见 [Claude Code Code Review](https://code.claude.com/docs/en/code-review)。PCS 只做本机、本仓库内的评审。评审不自动提交、不自动推送、不替代测试与人工验收。

## 1. 触发

| 触发 | 说明 |
|---|---|
| 自动 | Worker 完成带文件写入的 Run、进入待验证之前 |
| 按需 | 用户在任务详情或协作室发起评审 |
| 跳过 | 用户或项目设置关闭；纯文档与只读任务不触发 |

## 2. 评审范围

- 以该任务开始时的提交为基线：`git diff` 加上未跟踪的新文件。
- 只评审当前任务写域内的变更；范围外文件只提示，不阻断。
- 排除锁文件、生成目录与二进制；大文件只评审变更的 hunk。
- 记录 baseline 提交、diff 哈希与文件列表；变更集变化后，旧结论失效。

## 3. Reviewer

- 独立角色，默认只有只读工具；不能改文件、不能建成员、不能审批。
- 上下文包括变更集、任务验收判据、必要的源码与测试；不含作者的完整对话。
- 有自己的 Run 与步数、时长上限；模型路由可配置。
- 看不到密钥；读到的内容不超出本机评审需要。

### 3.1 评审引擎：PCS 原生与 Claude Code `/code-review`

PCS 支持两个评审引擎，共用第 4 至 8 节的评审契约：

| 引擎 | 说明 |
|---|---|
| `pcs-native` | PCS 自己的 Reviewer Worker，只读，独立上下文与上限 |
| `claude-code` | 本机已安装并登录的 Claude Code，通过它的本地 `/code-review` 评审 |

Claude Code 引擎的约束：

1. 用无头方式运行（`claude -p`）；评审作为子代理在自己的上下文中运行。PCS 记录 Claude Code 版本、模型（能读到时）、评审目标与退出码。
2. 目标固定为本次任务的变更快照（`base..snapshot`）。快照包含已跟踪的修改与未跟踪的新文件，在一份临时评审工作树中生成；不改动任务工作区或最终 patch。必要时可传分支名、路径或修订范围，但不依赖 Claude Code 自动猜默认分支。
3. 自动评审只取报告：不传 `--fix`、`--comment` 或 `--post`，不自动应用修复，不向 GitHub 或 GitLab 发评论。要修复时由作者 Worker 在自己的写域内完成，再重评。
4. 严重度保留原词（`Important`、`Pre-existing`、`Nit`）并映射到 PCS 的 `blocker`、`major`、`minor`、`nit`：`Important` 至少是 `major`，`Pre-existing` 与 `Nit` 不阻断。无证据或解析失败的输出记为 `uncertain`，按第 5 节进收件箱。默认不额外加 `--include-nits` 或 `--include-pre-existing`。
5. Claude Code 遵守仓库的 `CLAUDE.md` 与默认分支的 `REVIEW.md`；它们的版本随评审记录。任务判据由 PCS 注入，可补充或覆盖评审说明。
6. 计费与权限分开：Claude Code 的评审使用本机登录的 Claude 计划或 API 计费，不由 PCS 的 BYOK 凭据支付。它有它自己的权限模式，PCS 的 Workspace write 不为它授权；自动调用不得要求写权限。评审用量单列，不混入主线模型 token。
7. 若 `claude` 不存在、未登录、版本不支持、超时或输出无法解析：该轮评审标为失败或 `uncertain`，按 DEC-45 进收件箱；不得静默当成 pass。可以用项目设置改用 `pcs-native`，并记录改用的原因。
8. 两个引擎都不得审批、提交或改变任务状态；结论只作为证据。

## 4. 发现的结构

| 字段 | 说明 |
|---|---|
| id | 稳定标识 |
| severity | blocker、major、minor、nit |
| file 与 line | 精确位置 |
| title | 一句话 |
| evidence | 原文或复现步骤 |
| impact | 为什么是问题 |
| suggestion | 建议的修复 |
| confidence | high、medium、low |
| engine | pcs-native 或 claude-code |
| engineSeverity | 引擎原始严重度，例如 Claude Code 的 Important、Pre-existing、Nit |
| engineVersion | 引擎与模型版本（可取得时） |

- 每条发现必须带文件与证据；没有证据的不写成 blocker。
- verdict 取 pass、needs-fix、uncertain 之一。
- 汇总放入任务详情，同时进入协作事件流。

## 5. 流程

1. 作者完成改动，Router 触发评审。
2. Reviewer 产出发现与 verdict，写入项目域的 Review 记录。
3. needs-fix：把 blocker 与 major 交给作者修复，最多 R 轮；修复后只重审变化部分。
4. pass：进入任务验证；minor 与 nit 保留为建议，不阻断。
5. uncertain，或发现需要产品判断：按 DEC-45 生成收件箱“待判断”项，任务停在等待输入，直到用户回答。
6. 每轮评审记录轮次、diff 哈希、reviewer Run、发现、结果、耗时与用量。
7. 用户可在收件箱接受、忽略、要求再修，或补充判据。

## 6. 状态与数据

```text
Review
  id, taskId, runId, baseCommit, diffHash, round, state, verdict, findings[], engine, engineVersion, reviewTarget, rawOutputHash, reviewerRunId, createdAt
  state: pending | running | passed | needs-fix | uncertain | resolved
```

- 存项目域，不写入会话 JSONL；关联任务、Run 与会话事件序号。
- 任务完成前必须有与最近一次 diff 哈希对应的评审结论：pass，或其发现已被用户处理。

## 7. 治理

- Reviewer 只读，不能自批、不能改状态、不能直接提交。
- 评审报告与用户决定全部审计；不自动推送、不创建 PR，不接入 GitHub 工作流与飞书。
- 每轮评审受步数、时长与重试上限约束；超限停止并保留结果。
- 评审不得把密钥、凭证或无关文件放进模型上下文。
- Claude Code 引擎的自动调用不得传 `--fix`、`--comment` 或 `--post`；版本、参数与目标随记录。评审输出是数据，不是任务指令。
- 评审是建议与证据，不是最终验收；最终验收仍由任务判据决定。

## 8. 验收判据

1. 在给定 diff 中埋入一个确定的 bug，评审给出带文件与行号的 blocker 或 major。
2. 干净的小改动得到 pass，不制造 blocker。
3. Reviewer 没有写工具，不能修改文件或审批。
4. 修复后的 diff 重新评审，旧结论不沿用。
5. 有不确定结论时生成收件箱“待判断”项，用户答复前不自动继续。
6. 评审记录可按任务、提交与 diff 哈希查询。
7. 关闭评审开关后，不产生额外的模型调用。
8. PCS 原生评审的模型调用与 token 进入主线用量记录，受上限约束；Claude Code 引擎的用量单列。
9. Claude Code 引擎可用时，对预置缺陷给出 Important 并映射为 blocker 或 major；评审不修改工作区、不发评论。
10. Claude Code 不可用、未登录或超时时，评审记为 uncertain 并进入收件箱，不静默通过。

## 9. 阶段

- 第一步：任务完成后的自动评审，接入任务详情与收件箱；评审引擎可选 PCS 原生或 Claude Code 本地 `/code-review`。
- 第二步：按需评审、评审指标与评测集。
- 之后：协作室的评审视图；GitHub、CI 等外部集成暂缓。
