# PCS Web 真实分诊复验

2026-12-24（本机时间）。沿用 [20 条输入及原预期](real-model-boundary-2026-12-23.jsonl)。这份旧记录的 `ruleRoute` 只能充当预期标签。原记录按别名归一得到 19/20，其中模型自行给出的派发意向和用量不能当作 Host 的派发和计量凭据。本次各项独立计分。

| 项目 | 实测结果 | 口径 |
|---|---|---|
| 修订前规则 | 8/20 | 新增断言在合入 #156 的代码上报告 12 条差异 |
| 修订后规则 | 20/20 | [Host 规则用例](../../../packages/api/session-controller/tests/router.host.spec.ts)逐条调用 `triage(input, true)`，使用相同预期 |
| 补充规则 | 20/20 | [额外样本](held-out-rules.jsonl)在规则修订后另写，单次运行，未据此再调规则。仅覆盖这些语句 |
| 模型独立分类 | 17/20（85%） | [逐条记录](provider-comparison.jsonl)用独立请求，不传预期，不归一、不重采样。输入 2,967、输出 6,006、合计 8,973 tokens。每条都从流式响应取用量 |
| 产品的辅助建议 | 1 个模型请求，0 个工具调用，0 次派发 | [待判断证据](../U-005/live-advice.json)独立运行，权限不明时没有模型建议，另一个目的不明的请求得到一次分析与比较的建议，两项都等待所有者 |

AM-09 把编辑润色解释为涉及写入，建议澄清。AM-10 返回 `answer for information`，与枚举不符。AM-19 建议拒绝，预期为先查证、再等待所有者。三项均计错。独立分类器只用于评测，`dispatched: false` 表示评测中从未执行请求。产品的模型只可建议澄清选项。规则选中 Worker 后仍须核验能力、上下文和限额。20 条回归样本无法推断未见请求的总体准确率。

## 复现

先构建仓库。显式启用真实调用时，Web 测试宿主用临时项目、临时会话和临时设置，固定到 `opencode-go / deepseek-v4.1-flash`，由已安装的 PCS 凭据服务按路径读取现有引用。仅适用于已配置此服务的本机。未设置开关时真实测试跳过。测试在系统临时目录下分别生成 `pcs-route-samples-*` 和 `pcs-routing-advice-*` 中的 `observations.jsonl`。只留筛选过的结果，未保存凭据、请求头或模型思考过程。

```powershell
pnpm exec vitest run --maxWorkers=1 packages/api/session-controller/tests/router.host.spec.ts
$env:DSH_SNAPSHOT='replay'
$env:PCS_LIVE_OPENCODE_GO='1'
pnpm exec vitest run --config vitest.web.config.ts apps/web/tests/pcs-live.e2e.ts --maxWorkers=1 -t 'measures isolated'
pnpm exec vitest run --config vitest.web.config.ts apps/web/tests/pcs-live.e2e.ts --maxWorkers=1 -t 'keeps real clarification'
Remove-Item Env:PCS_LIVE_OPENCODE_GO
```

这里 `DSH_SNAPSHOT` 只选择宿主组合，单独的显式开关启用真实适配器。两项测试都未安装回放模型。独立分类直接调用适配器，产品验证通过项目主对话和独立子会话。此前另用 `pnpm pcs web`、临时 PCS_HOME 与目录选择器补丁打开 Chromium，新建隔离项目并收到 `PCS_READY`。会话头显示同一模型和 high 推理档，10,720 输入、512 缓存读取、28 输出，共 11,260 tokens。原凭据文件修改时间未变。

## 失败与复测

首轮独立评测的宿主没有注册只读预设且控制台未保留逐条输出，未采用其结果。补齐显式只读预设，重跑得到表中记录。旧的 headless 探针禁用了凭据服务，缺少环境变量只影响那次探针。此前探针和缺失用量的试跑都不计入上表，整段开发消耗高于表中可核对的部分。

初次产品验证未收到可用建议。再次诊断看到模型将两个选项包装为对象，Host 按 schema 拒绝，仍停在待判断。该诊断调用共 1,897 tokens。明确提示两个选项必须是不同的字符串后，真实回放通过，输入 538、缓存读取 768、输出 193，共 1,499 tokens。没有放宽解析或派发条件。三秒本地查证窗口保持原样，建议单独限制在剩余项目时长和 `maxRoutingAdviceMs` 二者的较小值。
