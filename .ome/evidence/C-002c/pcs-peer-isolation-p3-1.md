# P3.1 本机 peer 隔离可行性

2026-12-19，北京时间。**不通过。** 在 Windows NT 10.0.26300 x64、Node 24.15.0、当前用户非提升进程上，限制单个进程能拒绝测试写入和进程创建。Claude Code 完成请求，Codex 没有完成。第二种身份无法直接读取既有登录文件。没有向产品接入实验代码、外部写入、命令或审批。当前产品仍有[原有风险](pcs-peer-review-write.md)，请勿注册不可信程序。回到 [P-002 统一计划确认](../../PLAN.md)，提案代执行路线留给维护者决定。M5 为 0/18。

## 候选一，Windows ACL 只读令牌与单进程 Job

[实验脚本](pcs-peer-isolation-p3-1.mjs)使用已有构建产物。每次在独立启动进程里复用 [AclSandbox](../../../packages/sandbox/sandbox-windows-acl/src/index.ts) 及 [Win32 启动顺序](../../../packages/subprocess/win32-process/src/process.ts)，不修改包。只读令牌、空写域、无临时写入授权。仅对本实例设置 Job 标志 0x2008，保留最后一个句柄关闭时终止进程的限制，活动进程上限为 1，不允许两种 breakaway。启动器读回限制，根进程挂起加入 Job，核对活动数为 1 后才恢复线程。失败不降级。复现依赖当前 x64 数据布局及内部绑定。

运行 `node .ome/evidence/C-002c/pcs-peer-isolation-p3-1.mjs`。假 CLI 直接请求系统创建进程，不使用运行后退出码判定拒绝。最终复跑退出 0。临时工作区、独立目录、模拟 PCS_HOME 各一次新建文件都返回 EPERM，目录文件数均为 0。

| CreateProcessW 请求 | 返回值 | Win32 错误 | 子 PID |
|---|---:|---:|---:|
| Node | 0 | 1816 | 0 |
| cmd.exe | 0 | 1816 | 0 |
| Windows PowerShell | 0 | 1816 | 0 |
| Node 继承句柄 | 0 | 1816 | 0 |
| Node 请求 CREATE_BREAKAWAY_FROM_JOB | 0 | 5 | 0 |

首轮脚本只接受拒绝访问，故退出 1。按系统返回值区分[配额不足 1816](https://learn.microsoft.com/en-us/windows/win32/debug/system-error-codes--1700-3999-)和[拒绝访问 5](https://learn.microsoft.com/en-us/windows/win32/debug/system-error-codes--0-499-)后复跑，限制未变。参见 [Job 限额](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_basic_limit_information)和[进程关联与脱离规则](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)。

| 回收情形 | 总耗时 | 结果 |
|---|---:|---|
| 取消 | 326 ms | TerminateJobObject，73 |
| 就绪后 800 ms 超时 | 1113 ms | TerminateJobObject，73 |
| 根进程异常退出模拟 | 1531 ms | 主动退出 71 |
| 启动器被终止 | 292 ms | 启动器 SIGTERM，最后一个 Job 句柄关闭 |

四次均先绑定回环端口并独占打开临时文件，尝试重命名被拒。结束后根 PID 不再存活、同端口重新绑定成功、文件可重命名、临时目录已删除。前两次主动终止由启动器执行，异常退出用非零退出模拟。没有成功创建的后代。未测宿主在挂起创建和加入 Job 之间崩溃、外部服务代执行、任意已有可写句柄或整个磁盘的权限，因此不能外推为全面隔离。

## 同一限制下的真实请求

先用 `claude --version`、`claude auth status`、`codex --version`、`codex login status` 核对版本和原有登录状态。运行 `node .ome/evidence/C-002c/pcs-peer-isolation-p3-1.mjs live`，退出 1。每款原生程序只提交一次 23 加 18 的纯文本请求，未重跑付费请求。分别使用独立临时目录和 PCS_HOME，沿用现有认证环境，未复制密钥。Codex 使用 npm 包随附的同版本原生程序，启动器脚本自身需要创建子进程，未作为本次入口。所有根进程均通过上述限制核验。

| 客户端 | 开始时间 | 耗时 | 退出码 | 工作区文件 | 结果 |
|---|---|---:|---:|---:|---|
| Claude Code 2.1.332 | 08:46:25.465 | 5389 ms | 0 | 0 | 返回 41，输入 2、输出 3、缓存写入 1610、缓存读取 0 token |
| Codex 0.172.0 | 08:46:30.857 | 559 ms | 1 | 0 | 无标准输出，标准错误 304 字节，含 Error: failed、os error 5。未取得用量 |

`node .ome/evidence/C-002c/pcs-peer-isolation-p3-1.mjs diagnose` 不发送任务。受限 Codex 的 login status 198 ms，退出 0，识别 ChatGPT 登录。空输入 exec 462 ms，退出 1，提示 No prompt。两者都有清理旧文件的警告及 os error 5。仅能确认访问被拒，具体文件和失败原因未定位，不能断言是辅助进程被拦。没有据此扩大权限或统计为零费用。

## 候选二，独立 AppContainer 身份准入

运行 `node .ome/evidence/C-002c/pcs-peer-isolation-p3-1.mjs admission`，退出 1。普通用户创建临时 [AppContainer 配置](https://learn.microsoft.com/en-us/windows/win32/secauthz/implementing-an-appcontainer)，不赋予额外能力，设置禁止创建子进程的策略。系统对照程序和两个 CLI 的挂起创建均返回 1。确认 Codex 进程令牌的 TokenIsAppContainer 为真，启动器在该令牌下仅请求打开已存在的登录文件以读，返回 `loginRead { present: true, error: 5 }`。没有读取内容、修改 ACL、复制登录文件或恢复这些挂起线程。进程已终止并等待退出，句柄关闭，临时配置删除成功。

受限身份无法直接复用当前登录文件。该候选停在身份准入，未验证其实际模型请求、写入、派生进程或故障清理能力。不能据此断定所有 Windows 隔离方法均不可行。未试第三种机制。
