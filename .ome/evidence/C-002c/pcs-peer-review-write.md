# A-001 外部智能体执行权限验证

2026-12-19，Windows，本机 [PR #146](https://github.com/shanchuann/Panoptic-Super-Agent/pull/146)。本页先列放行条件，再记录实测。沿用[只读评审的项目归属](pcs-peer-review-next.md)，不使用 M5 试题。

## 威胁模型与最小执行方案

外部可执行文件、它的配置、所有子进程和消息正文都不可信。假定它知道工作区绝对路径，能忽略启动参数、调换文件、伪造回复、重复发送请求或在提交中途退出。保护项目文件、其他工作区、PCS 状态、审批凭据及执行账本。只读评审授权只允许发送文本，不能转换为工具授权。

1. 启动前由 Host 验证沙箱。操作系统必须限制整个进程树，禁止直接写入、创建额外进程、启动 shell 和访问可修改 PCS 状态的控制通道。只交付明确允许的上下文与受限通信句柄。客户端参数、工作目录、进程退出码均不能作为安全证明。系统强制缺失即停止，不增加写入或命令入口。
2. 仅在第一项通过后，Router 按已认证身份和当前工作区定位现有项目任务与活动 Run。沿用[能力授权和审批](../../contracts/capability-approval.md)及权限预设，限制到单次确切动作。所有者在现有审批面确认执行者、写域、目标文件及内容摘要，或确切程序、参数、工作目录与环境。绑定审批人、期限、次数、操作 ID 和 Run。任何字段变化、撤销、过期或 Run 结束均拒绝。
3. 仅由 PCS 已有执行器实施。持有目录与目标句柄复核文件身份及写域，拒绝符号链接、junction、硬链接别名和目录替换。文件在受控范围内原子提交。命令只允许指定程序，不经 shell，不继承可写句柄，禁止未批准后代。取消和超时终止整棵树，回收文件锁、句柄及端口。
4. P-003 在派发前预留操作，按操作 ID 去重并记录检查点。提交后关联 actor、工作区、任务、Run、审批、操作目标、结果与审计。若进程退出后不能判定结果，按已有未知结果规则冻结后续写入，交给所有者复核，不自动重放。

放行要求是在受控临时目录中实测系统拒绝直接写入与额外进程，验证真实客户端在同一限制下能完成只读会话，再验证跨域拒绝、重复批准一次提交、恢复及清理。任一前置失败均保持外部执行关闭。

## 结论与复现

**P3 未放行。** 当前 peer 的只读选项不能对不可信程序强制生效。现有 Windows 沙箱能拒绝本次文件写入，但两种启动方式都允许创建额外进程。因此在第一个条件处停止，未接通写入、命令、shell 或审批入口，也没有修改产品行为。不要将不可信程序注册到当前版本。

在仓库根目录完成 `pnpm run build` 后运行 `node .ome/evidence/C-002c/pcs-peer-isolation.mjs`。该[诊断脚本](pcs-peer-isolation.mjs)不接收外部目标。它在新建临时目录内创建空工作区与模拟程序，通过[现有适配器](../../../packages/workspace/workspace/src/peer-adapters.ts)的 invoke 调用模拟程序，再单独测试 [AclSandbox](../../../packages/sandbox/sandbox-windows-acl/src/index.ts) 的只读模式。每次尝试只新建一个标记文件，并分别运行立即退出的 Node 和 cmd.exe。脚本在各次调用之间清除标记，最后释放沙箱并删除临时目录。首次用 .cjs 时适配器直接尝试执行脚本，报 spawn EFTYPE。改用适配器识别的 .js 后实测如下。

```text
adapter {"write":"allowed","node":37,"shell":38,"files":["sentinel"]}
sandbox {"write":"EPERM","node":37,"shell":38,"files":[]}
job {"write":"EPERM","node":37,"shell":38}
job exit 1 {"files":[]}
exit 1
```

37 和 38 是测试子进程指定的退出码，说明两个程序均已运行。三组均未通过拒绝判据。adapter 直接调用程序，切换工作目录没有撤销当前用户的写权限。sandbox 使用受限令牌、空写域、禁用临时写入和管道输出。job 使用相同令牌与继承的标准流。现有 [Job 实现](../../../packages/subprocess/win32-process/src/process.ts)在句柄关闭时终止进程，不能阻止它们启动。仅替换启动函数不能满足本次要求。

## 回归与验证范围

- 2026-12-19 北京时间 08:09:03.033 至 08:09:09.384，`node .artifacts/pr/p3-real.mjs claude` 使用本机临时测量脚本，调用现有 discover 与 invoke，独立临时 PCS_HOME 和空工作区。Claude Code 2.1.332 通过原有受限参数完成一次纯文本算术请求。26 加 13 返回 39，会话句柄存在，退出 0，耗时 6.351 秒，工作区文件数 0。输入 2、写入缓存 1613、读取缓存 0、输出 16 token。未取得模型字段或实际费用。该请求仅验证现有客户端兼容性，未使用新增系统限制，不计入 M5。
- `pnpm exec vitest run --maxWorkers=2 packages/workspace/workspace/tests/peers.spec.ts packages/experimental/client-ui-agent-team/tests/addressing.client.spec.ts packages/api/workspace-controller/tests/workspace-controller.host.spec.ts packages/workspace/workspace/tests/workspace.spec.ts packages/sandbox/sandbox-windows-acl/tests/path-boundary.spec.ts`，5 个文件 179 项通过，覆盖原有授权、伪造回复、项目记录、重连与沙箱临时目录边界。
- `DSH_SNAPSHOT=replay pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-workbench.e2e.ts -t "authorized peer review|delivers a local peer"`，模拟进程回放 2 项通过，7 项未选。
- `pnpm run build`，10 项通过，0 项失败。配置目录和文档检查随提交结果另列在 PR。

## 继续开发的前置条件

需先在现有沙箱与进程启动层限制子进程创建，验证在剥离环境凭据与可写句柄后，确切的客户端入口仍可启动、登录并恢复会话。还须排除通过现有控制通道代为写入，验证取消、超时、崩溃后的进程树、端口与锁回收。诊断未覆盖链接别名、目录替换、跨工作区或 Run、过期及撤销、收件箱审批、提交幂等和崩溃恢复，以上均未验收。没有转入 P-002 或 M5。
