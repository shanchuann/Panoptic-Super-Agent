---
kind: upgrade-guide
description: "团队任务写入范围重叠时，现在会阻止冲突任务进入进行中状态。"
---

# 团队写入范围现在会阻止活动任务重叠

English | [中文](guide.md)

## 变更

过去 Team 任务 `writeScopes` 只会提示活动任务的范围重叠，不会拒绝操作。现在，Team Host 会拒绝会让重叠的工作区相对路径同时处于进行中状态的领取或重新分配命令，返回 `TEAM_TASK_WRITE_CONFLICT`，并在所属项目记录拒绝。此变化影响使用实验性 Agent Team 任务板的用户。

## 迁移

1. 为并行分派的任务设置互不重叠的工作区相对 `writeScopes`；若任务需要等待其他任务，则添加依赖。未设置写入范围的任务不参与重叠检查。
2. 收到 `TEAM_TASK_WRITE_CONFLICT` 后，检查错误和项目审计中指出的活动任务；释放或完成该任务后再重试。
3. 确认拒绝后任务仍为 pending，且项目审计包含 `TEAM_TASK_WRITE_CONFLICT`。