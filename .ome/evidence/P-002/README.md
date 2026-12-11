# P-002 项目问询与计划确认

在 PCS 项目主对话输入 `/plan` 和任务说明。澄清卡片可直接回答。计划评审包含目标、约束、排除项和验收判据。点击批准后，下一个获准的模型步骤可使用项目工具；计划模式期间，Host 只准许文件检查与请求人工交互。

## 已验证

- `pnpm run build` 通过 10 项。
- `DSH_SNAPSHOT=replay pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts -t 'answers a project clarification'` 通过。浏览器点击澄清选项和批准按钮，断言确认前无文件也无项目计划，确认后文件内容正确。账本只有批准后的实际写入。模型响应来自测试适配器。
- 首次复现卡片显示后点击落在图谱。修复点击区域后，回归还复现了确认前能写入；Host 改为在执行时读取当前 Session 的计划投影，复跑通过。
- 项目 Run 守卫、计划模式和问询工具聚焦单测 109 项通过。扩大的单测范围出现 Windows 创建符号链接的 `EPERM`，主线基线复现同一失败。

## 后续验收

当前入口由用户显式进入 `/plan`。Brief 保存在会话评审记录中。P-002 还需要在项目域保存结构化 Brief、绑定已确认的计划版本，并覆盖自动问询入口与重新确认。
