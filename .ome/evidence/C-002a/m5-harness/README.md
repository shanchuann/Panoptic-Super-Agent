# M5 本机试验和盲评

[预注册方案](../M5-preregistration.md)固定任务、顺序、工作区权限、模型、评分和判定条件。以下为 Windows 维护者操作。在源码根目录运行，准备仓库锁定的 Node、pnpm、离线依赖缓存、Playwright Chromium、Git 和 PowerShell 7。保留独立的无远端本机证据仓库，`$private` 指向其中已有的 `.ome/evidence/C-002a` 目录。不要把原始会话、登录地址、试验工作区或评分映射推上远端。

## 先做本机检查

```powershell
$h = '.ome/evidence/C-002a/m5-harness'
pnpm exec node --import tsx/esm --test "$h/offline.test.mjs"
pnpm exec node --import tsx/esm "$h/run.mjs" plan
pnpm exec node --import tsx/esm "$h/run.mjs" status $private
pnpm exec node --import tsx/esm "$h/run.mjs" preflight
```

`plan` 列出顺序和临时目录冲突。`status` 读取执行记录、首个未结束位置及控制器锁。两者都不启动模型。不要为开发或排错占用正式轮次的 ID。

`dry` 从本机 Git 对象创建独立的 detached 检出，离线安装锁定依赖并构建，通过 `pnpm pcs` 启动两个配置，在浏览器登记工作区并检查输入框，全程零提交。`preflight` 另跑进程树、两组路由、成员派发、域内写入、越界拒绝和中止落盘。预检只用回环地址、占位引用和单独的合成输入。全部检查通过才有 `checks-*/readiness.json`。诊断时可在相同机器使用 `dry-prepared` 或 `preflight-prepared` 加已有 `dry-*` 目录名，沿用该干净检出并新建检查目录。回环请求和预检均不计入正式试验。

## 正式执行和恢复

开始前另行确认模型额度、保密范围、操作人和独立评分人。只有现场明确允许时才同时设置进程开关 `PCS_M5_FORMAL=1` 和 `PCS_LIVE_OPENCODE_GO=1`。维持既有 OpenCode Go 端点，隔离 Host 通过原路径引用本机凭据，采集器不读取或复制密钥。将有效的预检回执路径赋给 `$receipt`。

```powershell
pnpm exec node --import tsx/esm "$h/run.mjs" formal $private $receipt
```

默认只做下一轮，追加 `--all` 按冻结顺序串行推进。每轮重新检出、安装和构建，使用独立的用户目录与可见浏览器。准备时间单列。提交前核验主会话的工作区写入预设、沙箱和询问策略，发送前先独占写入 `started.json`。30 分钟任务窗口从发送开始计算。允许的审批由现场操作人判断，每次审批、接管、澄清、救援都要在当轮结束前如实登记，备注仅用不含敏感信息的理由。

```powershell
pnpm exec node --import tsx/esm "$h/intervention.mjs" $trialDirectory $kind $reason
```

`$kind` 可选 `approval`、`takeover`、`clarification` 或 `rescue`。审批事件按标识配对。自动统计和人工登记的审批次数取较大值，其他介入逐项累加。模型参数或权限偏离时停止后续轮次并复核协议。缺用量、超时、取消、崩溃、材料不全和越界变更保留失败。禁止手改日志补成功。

异常退出先看 `status`，核对该轮浏览器、构建和 Host 子进程已全部停止，保存现场。只有确认已停止才运行以下恢复命令，`$controller` 使用状态列出的控制器 UUID，无锁时用 `-`。

```powershell
pnpm exec node --import tsx/esm "$h/run.mjs" recover $private $controller --confirmed-stopped
```

控制器存活时拒绝恢复。提交前的准备失败会在原卷改名保留现场，修复后才能从该轮重新准备。一旦有发送记录，未封存的执行仅按中断收口，不能补发。无法核实记录、已封存文件变化或顺序有缺口时停止，交由操作人核对。

## 盲评

18 轮按顺序封存后方可制包。使用全新路径，评分目录、映射、评分锁和总报告相互分离，均置于源码和证据仓库之外。只把匿名材料目录交给评分人。交接前人工检查材料中的路径、姓名和分组线索，有泄露疑虑就暂停交接。

```powershell
pnpm exec node --import tsx/esm "$h/score-pack.mjs" pack $private $scorer $map
pnpm exec node --import tsx/esm "$h/score-pack.mjs" lock $scorer $lock
pnpm exec node --import tsx/esm "$h/score-pack.mjs" report $private $scorer $map $lock $report
```

`pack` 将九对材料随机标为 X/Y。评分人只填各自的 `score.json`，逐项给分、填写必需判断、引用命令输出文件及退出码并给出理由。失败或缺件也要评分并写明原因。评分人用 `lock` 锁定全部评分和文件摘要，无需看到映射。保留评分锁和摘要再交给汇总者执行 `report`。汇总复核执行封存、分组映射和锁，保存各轮原始评分与理由，按预注册规则给出逐组和逐任务的 pass^3、耗时、用量、审批与人工介入。缺测值保留为空，不剔除失败，不自动开启任何协作能力。
