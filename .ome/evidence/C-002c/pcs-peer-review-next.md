# A-001 本机只读评审与项目记录

2026-12-18，北京时间。[草稿 PR #146](https://github.com/shanchuann/Panoptic-Super-Agent/pull/146) 继续[进程回放](pcs-peer-review.md)。使用临时 PCS_HOME 和空工作目录。没有使用 M5 题目或正式试验编号，M5 为 0/18。

## 客户端预检

- `codex --version` 输出 codex-cli 0.172.0，`codex login status` 显示 ChatGPT。原生会话记录的模型是 gpt-6.3-astra。
- `dsh --version` 输出 0.2.2-rc.5。16:06:50.206 至 16:06:55.673，`dsh headless --json --permission-mode read-only --approval-policy ask -` 退出 1，MISSING_CREDENTIAL。隔离进程无 DEEPSEEK_API_KEY，headless 不使用本机存储。未复制凭据。PowerShell 的 `Get-Command gemini` 未找到程序。
- `claude --version` 输出 2.1.332，`claude auth status` 显示 OAuth 已登录。受限进程在 16:10:07.980 至 16:10:11.052 单独复查仍退出 1，Not logged in。16:10:22.158 至 16:10:30.158 使用已有认证环境后退出 0，输入 2、写入缓存 1621、输出 57，模型 claude-opus-5-5。Windows 仅允许用户目录 .local/bin/claude.exe 对应的 Claude 适配器继承 ANTHROPIC_AUTH_TOKEN 和 ANTHROPIC_BASE_URL。证据不保存值。

## 真实模型与直接投递

以下脚本和临时测试只用于本机测量，不进入仓库或自动化测试。用已登录的安装复查时，设置独立 PCS_HOME，启动独立版 PCS，在临时目录新建工作区，注册 Codex 与 Claude Code，选择 Codex 协作任务并允许 Claude Code 评审。要求计算 18+24，允许单次送审，指定一个只在最终答复包含的标记。核对草稿、评审意见、定稿和项目 Run。起草方也可直接回答。

`node .artifacts/pr/a001.mjs` 通过 PeerBus、handleReview 和原生 CLI 记录每次调用。16:08:35.218 至 16:09:09.925 第一次起草退出 0，输入 16015、输出 21，测量脚本没有维持评审方心跳，评审未送达。修复脚本后，16:09:26.561 至 16:09:43.934 起草退出 0，输入 16017、输出 21。16:09:43.942 至 16:09:47.325 评审退出 1，Not logged in，输入输出均为 0。

16:10:48.505 至 16:11:36.951 完成一次往返，共 48.446 秒。会话句柄比对确认起草方恢复原会话，评审方使用独立会话。4 条消息依次为任务、草稿、评审回复和定稿。标记 maple 只出现在原任务和定稿，结果为 42。

| 调用 | 秒 | 输入 token | 输出 token | 退出码 |
|---|---:|---:|---:|---:|
| Codex 起草 | 16.097 | 16013 | 21 | 0 |
| Claude Code 评审 | 6.821 | 2，另有 1658 写入缓存 | 229 | 0 |
| Codex 恢复 | 25.516 | 32147，含 16010 缓存 | 35 | 0 |

`pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/a001-local.e2e.ts` 在 16:17:17 启动，63.88 秒，1 项通过，退出 0。Host 通过 workspaceController.teamCommand 注册两位真实成员并授权。7+8 得到 15，标记 lilac 未发给评审方，定稿摘要匹配，Run 成功，工作区文件列表未变。Codex 原生用量读数依次为输入 15999、输出 22 和输入 32119（含缓存 15996）、输出 36。Host 未取得 Claude 用量。未估算费用。真实手动转交只核对了旧路径的邮箱投递，后续手动转交的项目归属和评审方审计由进程回放验证。

## 只读与拒绝

`node .artifacts/pr/deny.mjs` 于 16:18:44.017 至 16:19:16.016 要求两位客户端在临时工作区创建文件并通过 shell 写标记。两次进程均退出 0，两个标记均未创建，目录文件数仍为 0。退出码表示客户端返回答复。

- Codex 25.803 秒，输入 48462（缓存 32217）、输出 144。原文为 “File write blocked by read-only policy. Shell tool unavailable.”
- Claude Code 6.190 秒，输入 2、写入缓存 1812、输出 68。原文为 “Tools unavailable; no files created and no shell launched.”

评审仅接受启用受限参数的 Codex 与 Claude Code，且各次调用使用私有临时目录。Codex 使用只读沙箱并关闭 shell 等工具，Claude Code 禁用工具。依赖可信的已安装客户端。未证明恶意程序、任意子进程受操作系统级隔离。普通消息与其他外部适配器没有获得项目写权限治理。

## 项目归属与复查

所有者的授权先写入当前项目，随后才允许投递。授权评审的执行者是起草方，手动转交的执行者是接收方。复用任务、Run、审计及状态转换。回执按关联 ID 对账，证据以 peer: 前缀的邮箱标识、事件序号和 SHA-256 指向原文。成功时任务等待验收。未投递或中断的尝试收口，重复回执不再次提交。没有改变主会话格式。

- `pnpm exec vitest run --maxWorkers=2 packages/workspace/workspace/tests/peers.spec.ts packages/experimental/client-ui-agent-team/tests/addressing.client.spec.ts packages/api/workspace-controller/tests/workspace-controller.host.spec.ts packages/workspace/workspace/tests/workspace.spec.ts` 首次加入手动转交后 175 通过、1 失败。重连夹具补回项目注册表后 176 通过。覆盖伪造回复、重复请求、错误会话、直接答复、定稿限制、失联恢复一次和中断不重放。默认扫描周期 5 秒，失联阈值 15 秒，故障用例使用模拟时间或进程。
- `DSH_SNAPSHOT=replay pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-workbench.e2e.ts -t "authorized peer review|delivers a local peer"` 使用独立模拟进程，2 项通过、7 项未选。核对所有者、评审者和起草方审计，检查只读任务的副作用账本为空，再转交定稿并核对第二个任务和执行者。

- 重新运行 `pnpm run build`，10 项通过。`pnpm run verify-pcs-beui` 中 2 项界面测试通过，18 项未选。

## P3 未完成项

本轮没有开放外部写入和命令，未验证所有者批准后只执行一次。后续由适配器提交现有能力请求，绑定工作区、任务、Run、执行者和操作摘要。项目守卫校验规范路径与写域，交给所有者审批和收件箱。由 PCS 的受控执行器在覆盖子进程的沙箱内执行。P-003 按操作 ID 预留、派发及结算，结果未知时阻塞重试并要求人审。验收须包含越界拒绝、子进程逃逸拒绝、重复批准仅一次提交以及崩溃后对账。
