# M5 试验准备脚本

本目录只维护 [M5 预注册](../M5-preregistration.md)的复现和采集脚本。Windows 上在预注册分支运行；需要锁定版本的 pnpm、仓库配置的 Node 和 Playwright Chromium。试验使用基线仓库的 PCS 入口及工作台 overlay，禁用全局自定义 Host 配置继承。

```powershell
pnpm exec node --import tsx/esm .ome/evidence/C-002a/m5-harness/run.mjs plan
pnpm exec node --import tsx/esm .ome/evidence/C-002a/m5-harness/run.mjs dry
```

`plan` 从预注册顺序表读取 18 个 ID，只显示计划与目录冲突。`dry` 在本地临时目录创建全新 detached worktree，安装并构建，串行启动 A/B，分别注册工作区、检查 composer 与 Workbench、截图并确认端口释放。两组使用独立 home。模型地址替换为本地请求计数器，凭据为占位符；脚本既不填也不提交提示词。已有独立构建的 dry run 可用 `dry-prepared dry-<8位十六进制>` 验证启动和浏览器步骤；这不改变正式试验每轮重建的策略。记录只在 `%LOCALAPPDATA%\Temp\superagent-m5-preflight` 下生成，不触及正式试验目录。

正式执行没有 CLI 入口，`trial.mjs` 是驱动草案。B 组 Lead 的原生工具调用与两个成员的持久化输入须分别匹配冻结文本。完成由持久化回合结束判定，不要求先看到 Stop 按钮。达到 30 分钟时先请求取消和等候落盘，再停止 Host 进程树。两组禁用模型生成标题；缺少主请求用量不补估。

Agent 向各自工作树内的 Git 忽略目录 `.cache/m5-results/` 写入；Host 停止后，Harness 把普通交付文件归档到 `%LOCALAPPDATA%\Temp\superagent-m5-results\<trial-id>`。不跟随符号链接或覆盖现有交付件。正式凭据只由 Host 从独立 home 读取；目标文件以当前用户独占 ACL 创建。

维护者若介入，用 `node .ome/evidence/C-002a/m5-harness/intervention.mjs <该轮证据目录> <kind> "<原因>"` 记录，`kind` 为 `approval`、`takeover`、`clarification` 或 `rescue`。命令只接受有启动标记的 trial；写入 `interventions.json`，每条为 `{at, kind, note}`，不写凭据或授权链接。

独立验证使用 `validate.mjs` 的 `tree`、`dispatch`、`write-inside` 和 `stop`；后 3 项使用自动脚本响应的 loopback 模型，作为验证单独计数，不用正式 trial ID，详见[执行前验证](../m5-preflight-2026-12-10.md#执行前验证)。

`score-pack.mjs` 接受四个参数：trial 证据父目录、结果父目录、全新的评分包目录、保存于评分包外的私有映射文件。每个配对独立随机标记 X/Y，只导出交付件和 patch，排除请求、会话与运行指标。交给评分人前逐件复核内容中的路径、秘密和显式组别线索；评分锁定后才解封映射。
