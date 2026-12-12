# PCS 主入口与单次交接

2026-12-12 在 Windows 上验证 DEC-40。标准 web 工作区使用同一个主会话、输入框和团队投影。普通消息仍由 Lead 处理。选择自动分发后，Host 按首个可识别操作选择角色，优先匹配标准名称，再匹配唯一的角色说明。仅使用空闲的 workspace-write 成员。点名可向运行中的成员发消息。成员间直发、项目写入与审批沿用已有守卫。

## 启动

初版仅在 CLI 启动时追加组合包。配置预览显示已启用，浏览器等待 Workbench 两次超时。改为启动与重载共用 loadProfileDirectory 后，用三个新的 PCS_HOME 和相同 web 清单复验。pcs --no-open 和 pcs workbench --no-open 均返回 HTTP 200，注册工作区后显示团队群聊、所有者和 Lead 对话。设置 PCS_COLLABORATION=0 后返回 HTTP 200，主输入框可编辑，协作入口隐藏。每次本地模型哨兵均观察到 0 次请求，退出后端口释放。

## 范围

规则路由覆盖写作、润色、翻译、调研、审阅、开发和数据分析。每次交接只选择一个成员，不自动创建、升级权限或并行执行。消息回执表示投递，成员完成工作后通过 send_message 回报，完整过程可在成员会话中查看。M5 仍为 0/18。C-001 的项目级模式覆盖、迟滞、升级信号和完整决策展示仍待验收。

## 本地验证

- pnpm run build 两轮各 10 项通过。第二轮验证统一的启动和重载逻辑。
- pnpm exec vitest run --maxWorkers=2 apps/cli/tests/args.spec.ts packages/boot/app-boot/tests/profile.spec.ts packages/experimental/agent-team packages/experimental/client-ui-agent-team packages/client/ui-workspace 覆盖 28 个文件，773 项通过。包括 21 个分类样例，以及角色冲突、忙碌、完全权限和点名。
- 设置 DSH_SNAPSHOT=replay，运行 pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts apps/web/tests/project-board.e2e.ts apps/web/tests/project-inbox.e2e.ts apps/web/tests/project-workbench.e2e.ts，4 个文件共 30 项通过。首次图谱回放因返回按钮位于页头而超时，修正定位后单例和四文件均通过。脚本模型回放验证从主输入框选择自动分发、写作成员回稿、群聊收件人、缺少翻译成员时保留草稿与审计。
- pnpm run gen-cordis-api 首次报告客户端事件缺少文档归属，登记后重跑生成 125 个产物，更新 1 个。pnpm run doc-sync 首轮 33 项通过、10 项失败。CLI 帮助、文档预算和目录检查通过。修订后 pnpm run verify-export-jsdoc、pnpm run verify-package-readme-summaries 和 8 对改动文档的 verify-translation-pairing 通过。根目录存在失效的 Vue 链接，改用 pnpm --dir website run build 构建通过。其余七类与 [M4 记录](../C-002c/m4-doc-sync-final-acceptance.md)一致，未修改无关文档。
