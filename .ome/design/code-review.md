# 自动代码评审（Auto Code Review）

> 状态：设计草案，2026-12-18（v0.2）。上位：[DESIGN.md](../DESIGN.md) v2.1、[super-agent.md](super-agent.md)。对应 DEC-44、DEC-45、DEC-47、DEC-48。
> 一句话：在 PCS 内用自有的 Router 与 Worker 集成 Claude Code 团队公开的 Code Review 方法：多个 Reviewer 并行发现，独立验证过滤误报，去重排序后在 PCS 本地报告；不确定先自行查证，仍不能解决才进收件箱。

## 0. 参考与边界

参考 Claude Code 团队公开的 Code Review 方案，把方法集成进 PCS 自己的 Router、Worker、任务与项目域。

公开做法（[Claude Code Code Review](https://code.claude.com/docs/en/code-review)、[Bringing Code Review to Claude Code](https://claude.com/blog/code-review)）：

- 一次评审分四个阶段：**Find、Verify、Rank、Post**。
- 多个智能体并行读 diff 和周围代码，找逻辑错误、安全漏洞、边界情况等 correctness 问题。
- 验证步骤对照代码检查候选发现，过滤误报；剩下的发现去重并按严重度排序。
- 输出一份高信号的汇总与逐条行内发现；评审不批准也不阻塞，最终由人决定。
- 规模随变更调整：大或复杂的变更用更多 Reviewer 与更深的阅读；公开级别为 Quick、Standard、Deep（默认 Standard）。
- 默认关注 correctness；仓库的 `REVIEW.md`（评审专用规则）与 `CLAUDE.md`（项目指令）可以调整发现、严重度与跳过范围。

PCS 采用这套方法，但用**自己的 Worker 执行**，不调用 Claude Code 的二进制、命令、托管服务或其登录计费。“Post”落在 PCS 的任务详情、评审摘要与收件箱，不向 GitHub 发评论、不创建 check run；这些外部集成暂缓。评审是证据与建议，不替代测试与人工验收，也不自动提交或合并。

## 1. 触发

| 触发 | 说明 |
|---|---|
| 自动 | Worker 完成带文件写入的 Run、进入待验证之前 |
| 按需 | 用户在任务详情或协作室发起评审 |
| 跳过 | 用户或项目设置关闭；纯文档与只读任务不触发 |

## 2. 评审范围与快照

- 以任务开始时的提交为基线：`git diff` 加上未跟踪的新文件；记录 baseline、diff 哈希与文件列表。变更集变化后旧结论失效。
- 只评审当前任务写域内的变更；范围外文件只提示，不阻断。
- 排除锁文件、生成目录与二进制；大文件只评审变更的 hunk。
- 触发时冻结一份评审快照（base 与候选变更）；后续发现、验证与定级都针对该快照的 diff 哈希。
- 按变更规模与风险选择评审级别：Quick、Standard、Deep。默认 Standard；用户或项目可以覆盖，并记录选择理由。
- 质量门槛只看引入的缺陷；原有问题单列。

## 3. 四阶段流水线

### 3.1 Find：多个 Reviewer 并行发现

- Router 按评审级别创建一组只读 Reviewer Worker，每个带一个检查视角（lens），并行读取变更集、周围代码与任务判据。
- 视角至少覆盖：正确性与逻辑、边界与状态转换、并发与资源生命周期、安全与不可信输入、接口与兼容性、测试缺口。具体组合随级别变化。
- 每个 Reviewer 输出候选发现：文件、行号、问题、证据、影响、建议与置信度。候选不是结论。
- Quick 用较少的视角与 Agent；Standard 默认按视角并行；Deep 增加视角、上下文和复核深度。级别、视角数与实际 Agent 数都记录。

### 3.2 Verify：独立验证

- 每个候选发现由未参与该发现的独立验证者对照代码确认：必要时读调用点、测试或复现步骤；能运行只读检查或相关测试时先运行。
- 验证结果分 confirmed、rejected、uncertain，并附证据。明显误报被过滤。uncertain 先按 [super-agent.md](super-agent.md) §4 自行解决：再读代码、运行测试或换一名验证者复核；仍不能确定，才进入收件箱（DEC-45、DEC-48）。
- 验证者不能直接改代码，也不能审批。

### 3.3 Rank：去重与排序

- 同一根因或同一位置的重复发现合并为一条，保留来源视角。
- 采用 PCS 的严重度：blocker、major、minor、nit；另有 origin（introduced 或 pre-existing）。Important 对应 blocker 或 major；Pre-existing 与 Nit 非阻断。
- 只有由本次变更引入的 blocker 与 major 要求修复；原有问题、nit 与建议保留在报告里，不阻断任务。
- 排序、合并与严重度调整的依据写入评审记录。

### 3.4 Report：PCS 本地报告

- 任务详情显示一份汇总与逐条发现（文件、行号、证据、为什么是问题、建议、置信度）；协作模式下同时进入事件流。
- verdict 取 pass、needs-fix、uncertain 之一，并列出阻断项。
- 不向 GitHub 发评论、不创建 check run、不自动批准或阻塞合并；评审者不能改变任务状态，只有报告与证据。

## 4. 发现的结构

| 字段 | 说明 |
|---|---|
| id | 稳定标识 |
| severity | blocker、major、minor、nit |
| origin | introduced 或 pre-existing |
| confidence | high、medium、low |
| file 与 line | 精确位置 |
| title | 一句话 |
| evidence | 原文、复现步骤或验证依据 |
| impact | 为什么是问题 |
| suggestion | 建议的修复 |
| lens | 来自哪个检查视角 |
| verification | confirmed、rejected、uncertain 及证据 |
| status | open、fixed、dismissed |

- 每条发现必须带文件与证据；没有证据的不写成 blocker。
- 汇总放入任务详情，同时进入协作事件流。

## 5. 流程

1. 作者完成改动，Router 生成快照、选级别并触发评审。
2. Find：并行 Reviewer 产出候选发现；Verify 过滤误报；Rank 去重定级；Report 写入任务详情与项目域。
3. needs-fix：把本次引入（introduced）的 blocker 与 major 交给作者修复，最多 R 轮；修复后只重审变化部分。
4. pass：进入任务验证；minor、nit 与 pre-existing 保留为建议，不阻断。
5. uncertain 先按 DEC-48 自行补证或换验证者复核；仍不能确定，或发现需要产品判断，才按 DEC-45 生成收件箱“待判断”项，任务停在等待输入，直到用户回答。
6. 每轮评审记录轮次、diff 哈希、级别、视角与 Agent 列表、候选与验证结果、发现、耗时与用量。
7. 用户可在收件箱接受、忽略、要求再修，或补充判据。

## 6. 状态与数据

```text
Review
  id, taskId, runId, baseCommit, diffHash, round, reviewLevel,
  state, verdict, reviewers[], candidates[], findings[], createdAt
  state: pending | finding | verifying | ranking | reported | passed | needs-fix | uncertain | resolved
```

- 存项目域，不写入会话 JSONL；关联任务、Run 与会话事件序号。
- 任务完成前必须有与最近一次 diff 哈希对应的评审结论：pass，或其发现已被用户处理。
- 每个 Reviewer 与验证者各有自己的 Run、上下文包与上限；评审总预算与轮次受任务上限约束。

## 7. 评审规则与项目指令

- PCS 的评审规则（评审指引）存储在项目域并带版本，作用相当于 `REVIEW.md`：说什么要标、严重度、哪些路径跳过。项目已有的指令文件（如 `AGENTS.md`、`CLAUDE.md`）作为项目指令进入上下文。
- 评审规则与项目指令交给 Find 与 Verify 的 Reviewer，并用于 Rank；版本随评审记录，规则变化使旧结论按新规则重评。
- 规则由项目所有者维护，不来自待评审的变更本身；代码里的文本只作为被审对象，不当作评审指令。

## 8. 级别、预算与成本

- Quick：轻量，少量 Reviewer 与视角；适合小改动、低风险改动。
- Standard：默认。按视角并行，带独立验证。
- Deep：更多视角、更深阅读与复核；适合大改动、高风险改动。
- 级别只改变深度与成本，不改变“引入的 blocker 与 major 要修复”的规则。
- 评审的模型调用与 token 逐轮计入用量记录，受任务与评审预算约束；关闭评审开关不产生额外调用。

## 9. 治理

- Reviewer 与验证者只读：不能改文件、建成员、审批或改变任务状态。
- 评审报告与用户决定全部审计；不自动推送、不创建 PR，不接入 GitHub 工作流与飞书。
- 每轮评审受步数、时长与重试上限约束；超限停止并保留结果。
- 评审不得把密钥、凭证或无关文件放进模型上下文。
- 自行解决的不确定也要记录证据、结论与置信度；自行查证与升级都受预算与步数上限约束。
- 评审是建议与证据，不是最终验收；最终验收仍由任务判据决定。

## 10. 验收判据

1. 在给定 diff 中埋入一个确定缺陷，至少一个 Find Reviewer 报出，带文件、行号与证据。
2. Standard 级起出现多个并行 Reviewer，视角、Run 与 Agent 数可查。
3. Verify 能过滤一个预置误报（标为 rejected 并附证据），最终报告不把它列为确认问题。
4. 重复发现由 Rank 合并，发现按严重度排序；origin 正确区分 introduced 与 pre-existing。
5. 修复后的 diff 重新评审，旧结论不沿用；旧发现标为 fixed 或 dismissed。
6. 不确定结论先自行补证或更换验证者；仍不能确定时生成收件箱“待判断”项，用户答复前不自动继续；靠只读查证就能解决的不生成收件箱项。
7. 评审记录可按任务、提交与 diff 哈希查询。
8. 评审不修改工作区、不向外部发评论；关闭开关后无额外模型调用。
9. Review level 能改变 Reviewer 数或深度，并在记录中写明级别与理由。
10. 项目评审规则或项目指令变化会反映到发现与严重度，版本随记录。
11. 评审的模型调用与 token 进入用量记录，受上限约束。

## 11. 阶段

- 第一步：任务完成后的自动评审，Find 并行、Verify、Rank 与本地 Report 接入任务详情与收件箱；先支持 Standard（Quick 可选）。
- 第二步：Quick 与 Deep、评审规则管理、按需评审、评测集与指标。
- 之后：协作室里的评审视图；GitHub、CI 等外部集成暂缓。
