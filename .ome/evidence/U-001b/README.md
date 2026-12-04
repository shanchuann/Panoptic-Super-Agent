# U-001b 项目收件箱验收

## 开工基线

[看板 PR #106](https://github.com/shanchuann/Panoptic-Super-Agent/pull/106) 先合入主分支。[GUI 基线 PR #108](https://github.com/shanchuann/Panoptic-Super-Agent/pull/108) 随堆叠切换到主分支，新的 `verify` 与 Devin Review 检查通过后合入。收件箱从合并 #108 得到的主分支创建。

| 检出与命令 | 通过 | 失败 | 跳过 | 耗时 |
|---|---:|---:|---:|---:|
| #108 合并前的检出，`pnpm run test:gui --maxWorkers 4` | 11,876 | 3 | 7 | 448.57 秒 |
| 合并后主分支，三个失败文件使用 `pnpm exec vitest run` 与 `--maxWorkers 1` 复测 | 172 | 0 | 0 | 29.98 秒 |
| 合并后主分支，`pnpm run test:gui --maxWorkers 2` | 11,879 | 0 | 7 | 754.06 秒 |
| 收件箱变更，`pnpm run test:gui --maxWorkers 2` | 11,899 | 1 | 7 | 888.80 秒 |
| 收件箱全量复跑，`pnpm run test:gui --maxWorkers 3` | 11,900 | 0 | 7 | 598.39 秒 |

使用 Windows 干净检出与冻结锁文件。合并前后的文件树一致。高并发运行中，目录选择测试的焦点停在 `body`，Windows 快捷键测试未捕获预期的错误回调，Markdown 预览的 YAML 渲染等待超时。降低本机并发后，全量再次通过这三项。仓库测试配置和用例保持原有判定。

收件箱变更的首次全量运行中，快捷键录制用例 `keeps recorder focus during a write and accepts another combination after failure` 在按键后读到 `aria-disabled=false`。该组件与用例的源码和主分支一致。相同文件分别在主分支与收件箱分支单跑，各通过 74 项。

复跑通过全部 11,900 项。其中新增的 21 项覆盖视图装配、纯函数和组件。对照 Vitest JSON 报告中的用例名称，7 项跳过均与开工基线相同。

## 聚焦验证

| 检查 | 结果 |
|---|---|
| `pnpm exec vitest run packages/api/workspace-controller/tests --maxWorkers 1` | 75 项通过，覆盖旧投影和待结算操作的新增字段 |
| `pnpm exec vitest run packages/client/ui-workspace/tests packages/client/ui-sidebar/tests --maxWorkers 1` | 606 项通过，覆盖十组任务快照、视图互斥、收件箱六态和焦点还原 |
| `pnpm exec vitest run packages/client/ui-theme/tests --maxWorkers 1` | 175 项通过 |
| `pnpm run verify-client-ui-i18n` | 1225 个客户端源文件通过 |
| `pnpm run typecheck` | 5 项通过 |
| `pnpm run build` | 10 项通过，含 Host 与客户端聚合检查 |
| 双语文档配对与导出 JSDoc | 四组变更文档配对通过，导出函数 JSDoc 复查通过 |

全库文档检查还报告了已有的 Markdown 链接、翻译配对、提交引用和术语问题。分支有一次返回类型标注检查失败，补齐标注后单独复查通过。

## 六态与焦点

| 状态 | 验收点 |
|---|---|
| 空 | 提示当前没有待处理事项，可返回图谱或继续主对话 |
| 加载 | 首次读取期间显示加载状态 |
| 错误 | 显示失败理由和重试入口。已有快照继续可见 |
| 成功 | 五个命名区域展示事项与原因，计数附在左栏入口的可访问名称中 |
| 项目不可用 | 清空缓存内容，将侧栏计数置零，隐藏零徽标 |
| 离线 | 保留当前项目的快照和计数，提供重试 |

组件测试检查了打开详情、证据定位、Escape 关闭和焦点归还。旧投影可省略时间、目标与原因。操作核对进入项目主对话，任务对象可从共用详情访问证据。

## 浏览器验证

无密钥 Web 夹具提供五项待处理数据。收件箱、左栏徽标、看板及 Host 投影均对账为五项。将一项阻塞任务迁回就绪后，条目消失，左栏与看板均更新为四项。从开始写入到浏览器同时观察到条目消失和徽标更新的单次计时见 [计数记录](counts.json)。

看板和收件箱的无密钥浏览器测试共三项通过。收件箱覆盖 Enter 打开入口、Space 打开详情、Escape 归还焦点、已有证据定位和返回图谱。切换项目后回到新项目的图谱，旧项目徽标清零。五类事项场景的控制台无错误。窄视口沿用左栏的自动收起，五类事项在两种宽度下均位于输入框上方。

| 视口 | 浅色 | 深色 |
|---|---|---|
| 1680 × 900 | [五类事项](light-1680.png)、[共用详情](details-1680.png) | [五类事项](dark-1680.png) |
| 860 × 900 | [五类事项](light-860.png) | [五类事项](dark-860.png) |

[打开收件箱并查看任务详情的演示](https://github.com/shanchuann/Panoptic-Super-Agent/blob/codex/p1-project-inbox-assets/project-inbox.gif?raw=true) 随项目 PR 提供。

## Web 回归口径

项目主对话的既有 15 项回归有 13 项通过。加上收件箱的两项和看板的一项，共 16 项通过。其余两项在合并 #108 的主分支也以相同数值失败，工具栏纵向位置分别为 841.5 与 807.5，原断言期望 842 与 808。两条断言和共享工具栏样式保持原样。

补充检查中，图标切换场景通过。新会话折叠的两条快照在两个检出均保留了随机工作区名称。设置外观在本分支遇到账户余额夹具断言，在主分支遇到材质快照差异。这些补充结果单独记录。
