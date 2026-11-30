# Panoptic Super 前端升级方案

2026-11-29。适用于桌面 Web 和 Electron 共用的 React 客户端。以当前工作区页面、包入口和 BeUI MCP 返回的组件源码为基线。

2026-11-30 已接入官方 Button Base、Input、Switch、Tabs、Message Bubble、Breadcrumb、Collapsible、Bookshelf、Timeline、Card Folder、Loader Helix 和 Chromatic Text Reveal。共享控件替换覆盖项目操作、设置、插件标签页和输入工具。书架启用等大书本与滚轮横移，时间线保留仅有序号的记录，余额卡片使用真实项目名和手动余额。富文本编辑器、图谱、文件树数据加载、左右栏尺寸和审批状态仍由各业务组件负责。

## 产品界面

每个项目继续使用一个主对话。用户从项目书架进入图谱，从节点打开只读历史，通过“引用节点”回到原输入框。简单问答、工作区内已授权的小改动和需要计划的任务沿用现有分流。前端改造复用当前状态和执行接口。

工作区页面共用一条顶栏。左侧显示返回操作和当前视图标题，中间放全局工具和左栏开关，右侧放当前页的主要操作。以中间内容区计算对齐，基准为顶部留白 50px、操作高度 46px。内容宽度不足时在共享外壳内换行。搜索、筛选和会话内工具放在各自内容区，设置表单和确认对话框沿用共享浮层规则。

左侧栏提供品牌、项目创建、时间线和个人主页。右侧工具区按需展开。保留图谱构图、节点动效、鼠标水波纹、书架翻出封面和输入框右下角锚定的交互。白色和深色使用同一套语义色，系统默认主题色与恢复默认入口纳入验收。

## 页面与组件

| 页面或区域 | 当前代码 | 接入方案与验收重点 |
| --- | --- | --- |
| 应用外壳和顶部工具栏 | `ui-layout` 的 `AppFrame`，`ui-sidebar` 的 `WorkspaceActionBar` | `expandable-action-bar` 承接顶部动作、悬停展开与键盘入口，`dropdown-menu` 和 `tooltip` 承接更多操作与提示。图谱、节点历史、时间线、书架、插件和自动化共用顶栏外壳。插件管理和自动化的跨页导航及主要动作接入同一排，筛选留在页面内。 |
| 左栏、右栏和窗口布局 | `ui-sidebar`、`ui-sidebar-right`、`ui-dockkit` | 左侧收放采用 `animated-sidebar` 与 `drawer` 的对应交互，工具侧栏按 `ai-sidebar` 的组合方式接入。保留原生窗口标题栏避让、侧栏拖宽、右栏聚焦与独立关闭。 |
| 项目入口、书架 | `ui-workspace` 的 `ProjectShelf` | 使用官方 `bookshelf` 源码。保持书架居中、大封面、滚轮横移、方向键操作和底部居中的“打开项目”。新项目弹窗复用目录选择流程。 |
| 沉浸图谱与节点历史 | `ui-workspace` 的 `ProjectGraph`、`ui-conversation` | 图谱和涟漪保留项目专用实现。节点卡片使用 `tooltip` 的浮层与键盘焦点机制。历史复用消息组件，只展示对应的记录和证据，引用写入主输入框并保留草稿。 |
| 项目时间线 | `ui-workspace` 的 `ProjectTimeline` | 使用官方 `timeline` 的卡片、轨道、拖动和过渡。日期与事件顺序来自当前项目记录，点击原始记录可定位会话。 |
| 主输入框、模型和附件 | `ui-conversation`、`ui-model-selection`、`ui-attachment`、`ui-reference`、`ui-commands` | 从 `chat-app` 组合 `prompt-input`、`voice-note`、`attachment-upload` 与 `command-palette`。模型菜单锚定在触发处，列表滚动时隐藏滚动条，思考强度用紧凑的右侧 `arc-picker`。保留模型分组、权限档位、IME、快捷键、输入框缩放和只读权限限制。 |
| 消息、运行、审批和产物 | `ui-chat`、`ui-trajectory`、`ui-approval`、`ui-tool`、`ui-plan`、`ui-deliverables` | 采用 `message`、`message-bubble`、`message-scroller` 和 `streaming-response` 呈现对话。`agent-activity` 折叠执行步骤，`tool-approval` 和 `approval-card` 绑定真实授权，`code-block`、`file-diff`、`citations` 展示结果和来源。 |
| 文件、目录和右栏工具 | `ui-directory-picker-browse`、`ui-sidebar-files`、`ui-sidebar-documentpreview`、`ui-sidebar-terminal`、`ui-sidebar-browser` | 用 `breadcrumb`、`file-tree`、`tabs` 与 `collapsible` 统一导航层。保留系统目录选择、搜索、原位置展开、文件拖拽引用、终端和预览的实际工具逻辑。 |
| 插件和更多 | `ui-plugin-manager`、`ui-plugin-market`、`ui-settings-plugins` | 使用 `tabs`、`morphing-search`、`bouncy-accordion`、`dropdown-menu`。安装、启停和配置依旧由现有插件服务处理，展示失败原因与恢复选项。 |
| 自动化、计划和后台任务 | `ui-schedule`、`ui-jobs`、`ui-goal`、`ui-plan` | 使用 `tabs`、`select`、`input`、`collapsible` 渲染列表、表单和详情，复用 `alert` 呈现运行失败。保留时区、下次运行预览、暂停恢复和历史状态。 |
| 设置、模型服务和账户 | `ui-settings-shell`、`ui-settings-general`、`ui-settings-models`、`ui-settings-account`、各设置子包 | 统一 `tabs`、`input`、`switch`、`select`、`collapsible` 与 `bouncy-accordion`。模型配置明确区分协议、Base URL、API Key、模型和连接测试。`card-folder` 显示项目余额及来源，现有手动记录路径继续可用。 |
| 个人主页和外观 | `ui-theme`、`ui-sidebar`、`ui-primitives` | 左下角个人入口使用 `tilt-card` 和 `shader-background`。编辑表单用 `input` 与定高简介控件。外观使用 `theme-toggle` 的 Blinds 过渡，主题色弹窗组合 `cylinder-carousel`、`color-selector`、`color-picker`。色球循环保持圆柱透视，选色立即更新外壳和浮层。 |
| 启动、推理和全局反馈 | `apps/web` 的启动页、`ui-chat`、`ui-primitives` | 启动用 `text-reveal`，推理用 `chromatic-text-reveal` 和 `loader` 的 Helix。连接状态、成功与可恢复错误用顶部居中的 `animated-toast-stack`。需持续阅读的错误用 `alert`，需要确认的操作使用 `center-morph-modal` 或共享对话框。 |

## 组件接入与维护

- 共享 BeUI 源码和许可证保存在 `ui-primitives/src/beui`，`apps/web/src/beui.css` 负责生成主题相关的工具类。顶部工具栏和语音输入已按 BeUI 外观适配，业务接线可随组件迁移继续复用。
- 每一批用 BeUI MCP 与 registry 取实际源码，记录 slug、取用日期、依赖、许可证、预览所用变体和本地改动。共享组件进入 `ui-primitives`，页面在所属 UI 包内接入。将 `chat-app` 作为消息、输入和活动等组件的组合范例，逐层接入真实状态。
- 应用层维持现有 Cordis 模块、项目状态、会话与 RPC。用现有主题服务提供语义色，处理可点击文字与图标、选中态、描边、焦点、图谱以及 portal 浮层。状态色表达成功、警告和错误，代码高亮和书本封面保留各自色彩。容器内作用域接入 BeUI 样式，沿用 pnpm 锁文件。
- 校准官方动效时核对初始、悬停、按下、展开、关闭、减弱动态效果以及键盘操作。产品文案走中英文词典，主题和平台差异由共享组件处理。一次迁移完成后移除该页面已经失去引用的旧样式与适配器。

## 实施顺序

| 批次 | 交付 | 进入下一批的条件 |
| --- | --- | --- |
| 1 外壳和基元 | 共享顶栏、左右侧栏、按钮与浮层，主题变量、状态提示和关闭动画 | 图谱、节点、时间线、书架及全局页切换保持对齐。开关右栏和关闭色盘过程连续，默认与自定义配色可切回。 |
| 2 项目链路 | 新建与目录选择、书架、图谱节点、历史和时间线 | 建项目、切项目、返回节点历史、引用节点可连续完成。刷新后恢复到正确的项目主对话，书架和图谱的现有交互通过回归。 |
| 3 对话和执行 | 输入、模型和思考强度、语音、附件、消息、工具、审批与证据 | 使用无密钥录制会话或本地适配器重放流式输出、取消、错误、批准和拒绝。发送的模型和权限取值与界面一致。 |
| 4 管理与个人 | 右栏文件工具、插件、自动化、设置、个人卡片和余额 | 测试 API Key 保存和错误反馈、自动化时区、文件定位、主题恢复默认与重启读取。按接口证据区分余额来源。 |
| 5 整体验收 | 启动和推理动效、浏览器与 Electron 核对、重复样式清理 | 启动动画完整播放。业务准备失败时有错误入口。确认键盘、加载、错误和空状态，收集前后截图和构建结果。 |

每批按 UI 包保留可独立回退的提交。共享控件先在一条真实工作流中验收，再扩展到其他页面。

## 验收矩阵

| 维度 | 验收方式 |
| --- | --- |
| 几何与窗口 | Windows Web 和 Electron，至少检查 1280×800、1440×900、1920×1080 以及 125% 缩放。宽内容区的同排按钮高差和顶部坐标差均不超过 1 CSS px。窄内容区、打开右栏和侧栏过渡时检查无覆盖。 |
| 双主题及浮层 | 系统、浅色、深色分别验证预设、任意合法自定义色、恢复默认和刷新恢复。持续滚轮跨过首尾确认透视不塌陷。关闭子弹窗时外观设置和背景工作区连续可见。 |
| 主工作流 | 创建项目、打开书架、切项目、进入节点、查看历史、回到图谱并引用，检查草稿与状态隔离。文件与目录选择覆盖正常、空目录、权限失败。 |
| 输入、模型和实时事件 | 中文输入法、键盘、模型搜索滚动、不同思考强度、拖动输入框、附件、流式响应、审批、取消和断线重连。先用测试适配器验行为，真模型联调使用 Panoptic 自己的配置。 |
| 反馈与无障碍 | 对比成功、错误、警告、重连、加载和空态。验证读屏状态播报、Escape 关闭和焦点归还、减弱动态效果，以及遮罩和窗口标题栏。 |
| 性能与交付 | 记录换页、右栏开合和流式输出的帧表现及构建包大小。用现有 Web 端到端测试覆盖对应工作流；有会话输出变化时更新相关 keyless 快照。每批运行 Web 构建、`build:check` 和受影响的聚焦测试，记录验证版本。 |

官方组件依据：[BeUI 组件目录](https://beui.dev/components)、[Chat App](https://beui.dev/components/agents/chat-app)、[Cylinder Carousel](https://beui.dev/components/motion/cylinder-carousel)、[Attachment Upload](https://beui.dev/components/blocks/file-upload/attachment-upload)。
