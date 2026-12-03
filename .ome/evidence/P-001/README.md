# P-001 第二增量验收记录

验收日期：2026-12-03。开工提交和开发提交见 [提交清单](commits.json)。开发分支：`codex/p1-project-tasks-runs`。

上轮 Web 书籍和搜索调整保存在提交清单所列的独立 UI 分支，未进入本分支。实跑 `pnpm run test:web:built apps/web/tests/project-conversation.e2e.ts -t 'keeps the project shelf'` 通过 1 项。两处本地缓存使用 Git 本地排除，不进入项目提交。

## 基线及失败证据

| 命令 | 预期 | 实测 |
|---|---|---|
| `pnpm install --frozen-lockfile` | 无锁文件改动 | 通过，安装未变更锁文件 |
| `pnpm exec vitest run packages/workspace/workspace/tests/workspace.spec.ts --maxWorkers 1` | 开工基线 83 项 | 83 项通过 |
| `pnpm run typecheck` | 开工基线通过 | 5 项门禁通过 |
| 同一 Workspace 测试命令，在实现之前加入增量断言 | 除既有 83 项外，新增断言失败 | 83 项通过、6 项失败。主会话仍能定位到删除后的工作区，其他失败为缺少新的服务入口 |
| `pnpm exec vitest run packages/api/workspace-controller/tests/workspace-controller.host.spec.ts -t 'keeps empty graphs'`，投影实现之前 | 空响应保持原样，有任务时缺少新字段 | 如预期失败，差异包含任务标识与状态、Run、产物 |

## 提交分工

数据、项目服务、主对话工具、图谱投影与文档分别提交。见[提交清单](commits.json)。

## 状态机覆盖

| 实体 | 允许路径 | 拒绝路径 |
|---|---|---|
| Task 状态表 | 待办进入就绪、阻塞、取消；就绪可分配、阻塞、取消；执行中可等待、阻塞、取消；等待可恢复；阻塞可在条件满足后回到就绪 | 待办直接分配或完成；就绪直接验证或失败；已分配直接等待；运行直接回到就绪；等待直接完成；阻塞直接分配；取消重新就绪 |
| Task 守卫 | 同一计划自动释放已满足依赖的后继任务；失败后可由服务重新设为就绪 | 无验收判据、依赖未完成、依赖成环，以及未声明缺失项的阻塞 |
| Run 生命周期 | 排队、准备、运行、暂停、恢复、成功；失败回写任务；取消或阻塞时关闭活跃尝试 | 跳过准备、双活、重复启动、无证据成功、成功后再结束 |
| Artifact 版本 | 草稿至候选分别写入独立版本；路径、证据、哈希往返不变 | 引用了不存在的 Run 时拒绝导入，不写半份项目 |

## 导出导入示例

[示例 JSON](example-export.json) 使用合成标识。集成测试将服务实际导出的 JSON 序列化，再导入新注册的目录。任务、Run 和产物内部标识保持关联，产物哈希和审计条数不变，新记录使用新工作区和主会话标识，证据仍指向源会话。检查或打开证据正文需要源会话日志。缺失 Run 的归档被拒绝，目标无项目记录。

## 本轮增量回归

| 命令 | 预期 | 实测 |
|---|---|---|
| `pnpm exec vitest run packages/workspace/workspace/tests/workspace.spec.ts --maxWorkers 1` | 状态机、删除恢复、旧 v1、迁移往返 | 110 项通过 |
| `pnpm exec vitest run packages/api/workspace-controller/tests apps/web/tests/project-conversation.e2e.ts --maxWorkers 1` | 源码模式运行投影和访问控制 | 74 项通过。默认 Vitest 项目不收集 Web 文件，Web 行另记 |
| `pnpm run typecheck` | Host 与 Client 编译及聚合类型检查 | 5 项通过 |
| `pnpm run build:artifacts` | 可运行产物与 Web 构建 | 8 项通过 |
| `pnpm run build:check` | 用刚构建的产物检查 Host 与 Client 聚合类型 | 2 项通过 |
| `pnpm run verify-translation-pairing README.md packages/workspace/workspace/README.md packages/api/session-controller/README.md packages/api/workspace-controller/README.md` | 修改的双语文档一致 | 4 组通过 |
| `DSH_SNAPSHOT=replay pnpm run test:web:built apps/web/tests/project-conversation.e2e.ts --maxWorkers 1` | 构建产物上的项目会话与历史、任务工具、重启与写入核对 | 5 项通过。已检查缺失项错误进入原会话、Run 和任务持久化、重复写入被拦截 |
| `pnpm run test:docs` | 文档快速检查 | 初跑 16 项通过、5 项失败。修正本次新增的提交证据格式和 Session Controller README 段落位置后，分别复查以下受影响检查 |
| `pnpm run verify-package-readme-model-experience` | 修正后的模型体验段符合模板 | 363 个 README 通过 |
| `pnpm run verify-repository-references` | 本轮文档不新增维护型提交引用 | 只余 STATUS 历史段和既有调研文档的 3 个旧提交引用 |

全仓文档检查另有已删除 CI 文件的链接、归档上游 README 链接与配对、旧 ADR 配对和旧文档术语等继承问题。本轮没有改变这些文件或历史段。

通过的是项目域持久化、管理接口、只读投影与无密钥工作流。编辑和命令的未知结果仍需要人审；检查点、取消传播和完整故障注入进入 P-003。
