# M5 启动前检查

2026-12-10，用户批准的 [M5 预注册方案](M5-preregistration.md)已推送到 `codex/workbench-m5-preregistration`。提交前变更范围核对与 Git 空白检查通过，推送前类型检查 5/5 通过。试验提示提交 0 次，暂无实测指标，阶段 2 未放行。

`pnpm run verify-cli-help` 单独重试通过，7 份 CLI 帮助页均为最新。`DSH_GATE_CONCURRENCY=2 pnpm run doc-sync` 中 CLI help 也通过（26.50 秒）。全门禁运行 371.43 秒，36 项通过、7 项失败、0 项跳过。七个失败类别与 [M4 复验](../C-002c/m4-doc-sync-final-acceptance.md) 一致。本分支的预注册及命令基线也包含固定提交标识，命中了 repository references 检查。原始输出保存在本地证据目录的 `doc-sync-2026-12-10.log`。

## 启动阻塞

- 本机桌面 profile 选择 OpenCode Go 的 `deepseek-v4.1-flash`，推理档位为 `high`。尚未确认两套隔离 Host 发出的模型请求使用相同路由和参数。只应保存服务端地址、模型、推理档位及相关生成参数，认证头和密钥不得进入证据。
- 固定基线下还需验证每次启动使用独立的工作树、Host 数据和会话。交付文件由 Lead 写入专用结果目录，需验证该目录可以在两组相同的 Workspace write 权限下使用。

## 实测前修订

用户明确取消独立的 token 额度保护。每轮保留 30 分钟停止条件，记录全部会话的服务端 token 用量。适配器在请求结束时报告用量；如取消或故障导致会话缺少记录，按预注册判失败并保留已取得的记录。

## 隔离 Host 预检

此节更新上方启动阻塞的核验状态。预检从 PR #126 的合并提交建立独立 detached worktree。依赖安装耗时 1 分 32 秒，`pnpm run build:artifacts` 8 项通过，耗时 264.92 秒，见[构建输出](m5-preflight-assets/build.txt)。两组使用不同的 `PCS_HOME`、工作区和浏览器会话，分别加载 `m5a` 和 `m5b`。

| 检查 | A | B |
|---|---|---|
| HTTP | 200 | 200 |
| 模型 | `opencode-go / deepseek-v4.1-flash / high` | 同 A |
| 权限 | `workspace-write`，审批 `ask` | 同 A |
| 注册工作区后的输入框 | 可编辑 | 可编辑 |
| Preview Notice、控制台错误 | 无 | 无 |
| Workbench 入口 | 无 | 可见 |
| 主对话预检提示 `Reply with exactly: ready` | `ready` | `ready` |
| 主对话请求 provider `totalTokens` | 10,860 | 12,422 |

预检主对话的模型、推理强度和用量已从持久化会话记录复核。自动会话标题是独立请求，记录了 `low` 档位；上表没有把标题请求计入主对话用量。两次 `ready` 都属于预检，正式任务提示仍为 0，预检结果不计入 18 次试验。A/B 共享模型和权限配置，B 额外加载 Agent Teams 组合并开启工作台。注册工作区、确认 composer 可编辑和验证开关均发生在提示提交前。

启动使用 PCS profile，`--patch` 放在应用参数之前；工作区通过 in-page picker 注册，profile 预写 `welcomeNoticeVersion: 2026-09-28.1`。详见[预注册](M5-preregistration.md)。旧 Host 已停止，原端口无监听。Host 日志只保留脱敏地址；复核发现原凭据文件继承了额外 ACL，dry run 不复制任何真实凭据。

- A：[启动日志](m5-preflight-assets/host-a.txt)、[启动截图](m5-preflight-assets/host-a-workspace.png)、[请求后截图](m5-preflight-assets/host-a-prompt.png)。
- B：[启动日志](m5-preflight-assets/host-b.txt)、[启动截图](m5-preflight-assets/host-b-workspace.png)、[请求后截图](m5-preflight-assets/host-b-prompt.png)。

这次预检未验证 30 分钟停止、成员实测调度、仓库外结果目录写入或用量完整性。Windows ACL shell 不支持 `additionalWritableRoots`；不得以开启 Full access 或放宽两组权限来绕过这一限制。

## 零请求 dry run

从基线创建新的 detached worktree，运行 `pnpm install --frozen-lockfile` 和 `pnpm run build:artifacts`；构建 8/8 通过，耗时 288.85 秒。A/B 依次启动，各用新建的 home 和浏览器上下文，通过 in-page picker 注册此次工作树。确认 HTTP 200、composer 可编辑、Workspace Write 与 DeepSeek V4.1 Flash 可见，只有 B 显示 Workbench。关闭浏览器及 Host 进程后绑定原监听地址成功。会话没有用户消息、回合或模型请求记录，模型 loopback 计数为零；未生成正式 trial 记录或结果目录。

早期试跑发现 Host 会从 `PCS_HOME` 派生内部目录、浏览器需处理认证跳转、空凭据会触发初次设置页。复跑只传入 `PCS_HOME`，由浏览器处理认证，并使用指向 loopback 的假凭据。读取会话时按基线实现遍历 Zstandard 解码器的帧，未向模型发验证请求。

- [依赖安装](m5-preflight-assets/dry-install.txt)、[独立构建](m5-preflight-assets/dry-build.txt)、[运行结果](m5-preflight-assets/dry-result.json)。
- [A 组截图](m5-preflight-assets/dry-a.png)、[B 组截图](m5-preflight-assets/dry-b.png)。
- [Harness 使用说明](m5-harness/README.md)。

另用合成的 18 份交付件验证匿名评分目录，逐件检查没有 trial ID 和冻结提示；以假凭据验证 Windows 写入助手生成的文件只有当前用户 ACL。旧的 `workspace-a` 和 `workspace-b` 确认是空目录后已移除。

分支本轮复核中，`pnpm run verify-cli-help` 单独重试通过，7 份帮助页最新。改动前 `doc-sync` 为 35 项通过、8 项失败，较上一轮多一个 CLI help 失败。改动后全量复跑和整条 `dry` 命令的复跑遇到本机进程挂起，未取得通过结论；上面的 dry run 结果来自已完成的独立建树、安装、构建与 `dry-prepared` 浏览器验证。改动内的 Markdown 相对链接、Git 空白与脚本语法检查通过。

## 执行前验证

从已构建基线运行 `node --experimental-transform-types .ome/evidence/C-002a/m5-harness/validate.mjs <检查> <基线工作树>`。验证请求由 loopback 脚本响应，未访问真实模型。正式试验 0/18。

| 检查 | 结果 |
|---|---|
| A：`dispatch` | 原生 `spawn_teammate` 调用、名册与两个成员 Session 的输入一致；故意改一个空格时拒绝。见[结果](m5-preflight-assets/validation-dispatch.json)。 |
| B：`write`、`write-inside` | 仓库外写入触发 1 条审批，未批准、没有写入。按维护者确认改为工作树内的 Git 忽略目录；文件内容和退出后的归档均校验通过，0 条审批。见[拒绝](m5-preflight-assets/validation-write-external.json)和[复验](m5-preflight-assets/validation-write-inside.json)。 |
| C：`tree`、`stop` | 父子进程均退出；Host 测试以 1 秒替代正式期限，走同一取消、落盘、停止流程。回合落盘为 `aborted`，端口释放，丢失已落盘事件 0。见[父子进程](m5-preflight-assets/validation-tree.json)和[Host 停止](m5-preflight-assets/validation-stop.json)。 |
| D：`dry-prepared` | 同一 profile 模板禁用模型标题，A/B 均无任务提示和模型请求，`titleUsageAvailable=true`；执行实际本地模型回合的验证也未产生标题调用。见[dry 复验](m5-preflight-assets/dry-result.json)。 |

Host 停止测试覆盖活跃请求；父子进程测试覆盖已启动的子进程清理。两项均未运行正式 30 分钟试验。本轮只交付验证与预注册，正式入口继续锁定，阶段 2 未放行。
