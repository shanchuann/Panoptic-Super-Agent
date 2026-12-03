# B-006 GUI 基线验收

[修复前的 52 项失败清单](before.md) 来自合并 PR #107 后的 main。修复分支以通过 CI 的 PR #106 为基线，复用该分支的侧栏装配修复。完整测试前后使用同一台 Windows 主机、四个 Vitest 工作进程和同一份冻结锁文件。

## 全量结果

| 检出 | 通过 | 失败 | 跳过 | 耗时 |
|---|---:|---:|---:|---:|
| 主分支修复前 | 11,814 | 52 | 7 | 518.85 秒 |
| B-006 修复后 | 11,879 | 0 | 7 | 431.94 秒 |

修复后测试覆盖 691 个文件，7 项跳过的用例标识逐项与修复前一致。完整验证使用相同工作进程数与源码检出条件。

## 逐组对照

| 失败面 | 根因与判定 | 修法 | 验证 |
|---|---|---|---|
| A，侧栏 25 项 | 提供主题成为侧栏挂载的必要条件。此前两个夹具未提供服务 | 三个侧栏 spec 共用轻量主题服务，保留原有真实挂载与设置断言 | 侧栏目录纳入 A、B 聚焦回归 |
| B，模型设置 10 项 | 独立 PCS 提交把凭据路径变成插值字段，组件同时在普通模式和 PCS 模式选择正确的主目录。README 说明了这一优先级 | 测试从原字典生成期望，并填入测试环境的 `$cwd/.env` 和 `$DSH_HOME/.env` | 模型设置目录纳入 A、B 聚焦回归 |
| B，插件市场与 Creator 7 项 | 独立 PCS 品牌文案已有单独提交。测试仍期待 DSH 字样 | 更新兼容性文字和六条中英文草稿期望，保留原有参数与交互断言 | 插件市场与 Creator 对应文件纳入 A、B 聚焦回归 |
| C，悬停、描边与圆角 | 继承的样式在触控条件、描边宽度和共享圆角刻度上偏离规则 | 将悬停与键盘焦点分开，使用指针能力条件、半像素描边和已定义的圆角变量 | 分文件运行主题门禁，再跑完整主题目录 |
| C，焦点环与滚动条 | 两处控件和输入框使用局部焦点颜色，个人页与 Modal 的滚动条声明不成对 | 回到共享焦点环变量，保留错误状态和高对比度专用颜色。滚动条在浮层成对绑定 | 焦点环、滚动条门禁及真实 Web 双主题页面 |
| C，搜索结果面板 | 命令面板的外层对话框已拥有材质，内部 listbox 提供结果语义 | 在测试的精确表增加一个例外，见 [DEC-34](../../DECISIONS.md) | 菜单材质门禁保留原有检查方式 |
| D，文档预览分包许可 | 本机干净检出按原条件跳过，使用现有构建产物单跑通过。打包输出目录已隔离，但 tar 路径依赖 pnpm 是否返回绝对路径 | 从本用例自己的临时目录定位实际打包文件。未把偶发失败归因于测试顺序 | 构建产物存在时运行分包许可用例，全部许可断言照常运行 |
| D，Windows 文件打开 1 项 | 当前 Windows 返回 EPERM，无法创建测试文件的符号链接 | 仅在 Windows 报 EPERM 时模拟已拥有的本地文件系统链接元数据，继续经过真实 WorkspaceFiles 和打开路由。保留拒绝链接及打开绝对、相对常规文件的断言 | 运行完整文件打开 spec。支持创建链接的主机继续使用实物 |

侧栏、模型设置和两项旧品牌文案的聚焦回归共 524 项通过。主题门禁、文件打开及有构建产物时的许可检查共 206 项通过。客户端文案检查覆盖 1222 个源文件。

## 截图

同一套无密钥 PCS 浏览器场景，窗口尺寸为 1680 × 900。图谱缩放、个人页焦点、搜索面板及主题色对话框均在浅色和深色中打开并核对。

| 场景 | 浅色修复前 | 浅色修复后 | 深色修复前 | 深色修复后 |
|---|---|---|---|---|
| 图谱与缩放 | [截图](before-light-graph.png) | [截图](after-light-graph.png) | [截图](before-dark-graph.png) | [截图](after-dark-graph.png) |
| 个人页与焦点 | [截图](before-light-profile.png) | [截图](after-light-profile.png) | [截图](before-dark-profile.png) | [截图](after-dark-profile.png) |
| 项目搜索 | [截图](before-light-search.png) | [截图](after-light-search.png) | [截图](before-dark-search.png) | [截图](after-dark-search.png) |
| 主题色对话框 | [截图](before-light-accent.png) | [截图](after-light-accent.png) | [截图](before-dark-accent.png) | [截图](after-dark-accent.png) |

## 本地命令

- A、B 聚焦回归使用 `pnpm exec vitest run packages/client/ui-sidebar/tests packages/client/ui-settings-models/tests packages/client/ui-entry-customization/tests/menu.client.spec.tsx packages/client/ui-plugin-market/tests/discover.client.spec.tsx --maxWorkers 2`，耗时 52.90 秒。
- C、D 聚焦回归使用 `pnpm exec vitest run packages/client/ui-theme/tests packages/client/ui-deliverables/tests/present-open.host.spec.ts packages/client/ui-sidebar-documentpreview/tests/document-preview-license-bundle.client.spec.ts --maxWorkers 2`，耗时 32.27 秒。
- 完整构建 10 项通过，耗时 391.51 秒。客户端文案检查通过。
- 首轮修复后全量运行无断言失败，一个 Vitest worker 意外退出，报告中 `package-assets.client.spec.ts` 有 19 项未执行。该 spec 单独复跑 19 项通过。完整复跑单独执行。
- 另跑 Web 焦点用例发现浅色的预设蓝色期望已过期。在未改样式的 PR #106 上复跑出现同样的期望与实际颜色，属于独立 Web 测试。侧栏焦点环实测通过，浅色与深色截图均采集完成。

## 提交拆分

1. 共用侧栏测试主题服务与修复前证据。
2. 更新凭据路径及独立 PCS 文案的测试期望。
3. 修复共享主题门禁，登记项目搜索结果列表的精确例外。
4. 隔离打包归档读取及 Windows 文件类型夹具，记录最终验收。
