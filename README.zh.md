# Panoptic Super · 万象超级智能体（PCS）

[English](README.md) | 中文

<div align="center">
  <img src="docs/assets/brand/pcs-banner.png" alt="Panoptic Super 品牌横幅" width="100%">
  <p>开源自用，按项目管理，图优先，可演进</p>
  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-435E90" alt="MIT"></a>
    <a href="packages/"><img src="https://img.shields.io/badge/language-TypeScript-3178C6" alt="TypeScript"></a>
    <a href="packages/client/"><img src="https://img.shields.io/badge/UI-React%20%2B%20BeUI-355A80" alt="React + BeUI"></a>
    <a href=".ome/DESIGN.md"><img src="https://img.shields.io/badge/design-v1.2-435E90" alt="设计版本 v1.2"></a>
  </p>
</div>

Panoptic Super 是一个开源的个人超级智能体。它运行在用户自己的机器上，使用自带的模型接口与密钥，不依赖云端账号，也没有多租户与计费系统。

它不把聊天记录当作主界面。用户提出目标，系统建立项目，完成任务拆解、执行、验证与交付，整个过程以项目图呈现。第二天重新打开程序，智能体依据项目状态与记忆继续工作，不需要用户重复解释。

## v1.2 修订

设计说明书 v1.2 根据外部评审与技术报告明确了以下架构。

| 变化 | 说明 |
|---|---|
| 三个运行循环 | 交互循环负责理解意图与直接回答，执行循环负责任务与工具，学习循环负责记忆沉淀。三者共享项目状态，生命周期独立 |
| 执行账本与恢复 | 有副作用的工具调用记录幂等键与提交状态。崩溃后先查账本，不重复已提交的写操作 |
| 能力授权 | 项目工作区内已授权的写操作可以连续执行。越界写、删除、付款与对外发送仍需审批 |
| P1 收口 | 第一阶段只验证一条可恢复的闭环，其他模块实现最小接口 |
| 旁路提问 | 主会话旁开只读侧栏，共享当前快照，回复不进入主线，带入主线需确认 |

执行设计采用至少一次调用、副作用幂等和持久执行账本。详见 [架构决策](docs/adr/) 中的 ADR-0010 和 [可执行契约](.ome/contracts/)。

## 总体架构

<img src=".ome/manual/architecture-overview.png" alt="总体架构" width="100%">

架构分五层。体验层呈现项目结构、进度与待办。状态层保存项目域、会话事件与证据索引。决策层选择协作模式、编排执行与验证。能力层负责上下文装配、记忆、工具与模型接入。保障层处理治理、审计、资源上限与可演进契约。

项目域是协作状态的唯一权威。会话事件只追加并可回放。界面只读项目域投影，操作通过命令入口写入。

## 生命周期与记忆

<table>
  <tr>
    <td width="50%"><img src=".ome/manual/lifecycle.png" alt="四阶段生命周期"></td>
    <td width="50%"><img src=".ome/manual/memory-layers.png" alt="分层记忆"></td>
  </tr>
  <tr>
    <td align="center">问询、任务、交付、迭代四个阶段，阶段之间有门禁</td>
    <td align="center">证据、情节、事实、概念、画像五层，模型读概念，证据可回溯</td>
  </tr>
</table>

生命周期只约束需要交付的工作。日常问答由交互循环直接处理，不创建任务。记忆按作用域分为全局、项目、任务与执行体，项目记忆默认不因语义相似跨项目共享。

## 第一阶段的闭环

P1 只保证一条窄而完整的旅程。

1. 安装并配置模型接口，完成连通性测试。
2. 用一句话建立项目，确认目标、判据与排除项。
3. 生成任务图，执行若干任务，产物带证据。
4. 验证后交付，保留回滚点。
5. 关闭程序，重新打开，恢复活动任务，说明已完成与下一步，不重复已提交的写操作。
6. 导出、备份或删除项目。

这条闭环拆成两段。P1a 先走通骨架，P1b 补齐六态、交付清单与发布收口。恢复与执行账本是发布门槛，不是后续优化项。

## 当前状态

当前可在本地使用项目图谱、项目书架、时间线和主对话。节点历史支持只读回看与引用，切换项目时恢复对应会话。没有登记主对话的项目会按保存的顺序，沿用首个符合条件且有历史的对话。设置中可配置模型服务、个人卡片和主题，查看已记录的 Token 用量，并手动维护账户余额。

## 已知限制

项目恢复可核对受支持的本地文本写入，核对项为目标路径、字节数与 SHA-256。中断的编辑或命令目前没有可核对的后置条件，需人工查看证据后处理。项目导出包含元数据与证据引用，原始文件和会话日志需另外保存。执行检查点和进程取消由 P-003 验收。

## 桌面与 Web 界面

工作区采用 React 和 BeUI。共享按钮、输入框、开关、标签页，以及项目书架、时间线、目录面包屑、用户消息气泡、推理动效和余额卡片使用 BeUI 源码，与 Panoptic 的浅色、深色和自定义主题色配合。图谱、节点水波纹、富文本输入、文件操作和执行记录使用项目自身的组件及数据接口。

前端源码位于 `packages/client`。BeUI 源码、辅助函数与 MIT 许可位于 [ui-primitives/src/beui](packages/client/ui-primitives/src/beui/)，构建入口在 `apps/web`。后续的页面映射与验收项见 [前端升级方案](.ome/design/frontend-upgrade.md)。

## 仓库结构

| 根目录入口 | 用途 |
|---|---|
| `apps/`, `packages/`, `native/`, `vendor/`, `python/` | 产品入口、运行组件、原生扩展、随仓库维护的依赖副本与 Python SDK |
| `docs/`, `.ome/`, `website/` | 贡献者文档、项目规格、验收记录与文档站 |
| [`docs/assets/brand/`](docs/assets/brand/) | 品牌素材，含标志、品牌标志和设计理念图 |
| `package.json`, `pnpm-*.yaml`, `Makefile`, `scripts/` | 工作区依赖、版本锁定与开发命令 |
| `tsconfig*.json`, `tsdown.config.ts`, `vitest*.ts`, `pytest.ini` | Host、客户端和测试的 TypeScript 工程、打包及测试配置 |
| `benchmarks/`, `snapshots/` | 基准程序、录制会话和测试夹具 |

通过 [Python SDK 指南](docs/user/guide/python-sdk.zh.md) 安装 SDK，运行 `jsonrpc-agent` 最小示例。独立的基准任务使用独立的工作区和会话。

基座代码以 squash 方式导入，未并入上游历史。本项目不跟进上游更新，遇到高危安全漏洞时人工评估是否移植。

## 文档地图

| 文档 | 内容 |
|---|---|
| [设计说明书](.ome/manual/manual.pdf) | v1.2，二十五页，含架构图与契约索引 |
| [可执行契约](.ome/contracts/) | 项目状态、运行循环、上下文装配、记忆生命周期、能力授权 |
| [总体设计](.ome/DESIGN.md) | 分层、模块、决策与演进路线 |
| [范围](.ome/SCOPE.md) | 做与不做，模块验收 |
| [任务图](.ome/PLAN.md) | 任务卡、依赖与写域 |
| [决策登记](.ome/DECISIONS.md) | 已确认决策与重议条件 |
| [架构决策](docs/adr/) | ADR-0001 至 ADR-0010 |
| [评测集](.ome/evals/tasks.jsonl) | 基线任务与指标口径 |

## 本地运行

~~~sh
pnpm install
pnpm run build
pnpm run typecheck
pnpm run test
pnpm pcs web
~~~

开发运行时固定为 Node 24.15.0，由 `pnpm install` 安装到项目环境。PCS Web 和桌面使用 `~/.pcs` 保存项目、会话、配置和凭证，可通过 `PCS_HOME` 更改数据目录。桌面启动命令为 `pnpm run start:desktop`。

- 点击左栏「新项目」选择目录。已有项目通过工作区底部工具栏的「项目」打开书架，可用滚轮横移并预览封面。
- 图谱节点支持悬停预览。点击查看关联历史，使用「引用节点」将来源加入主对话草稿。
- 拖动输入框左上角的曲线把手调整尺寸。模型菜单从输入框内的模型按钮展开。到「设置 / 模型」选择服务协议并填写该服务的 Base URL 和专用于 Panoptic 的 API Key，再测试连接。

## 许可

本项目采用 MIT 许可，双版权归 DeepSeek 与山川不念旧所有。来源与导入方式见 [NOTICE](NOTICE)，第三方依赖通告见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
