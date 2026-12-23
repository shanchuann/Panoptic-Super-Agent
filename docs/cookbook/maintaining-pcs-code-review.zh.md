# 维护 pcs-code-review 技能

[English](maintaining-pcs-code-review.md) | 中文

[pcs-code-review](../../.agents/skills/pcs-code-review/SKILL.md) 关注万象超级智能体中可复现的缺陷。依据[项目队列](../../.ome/PLAN.md)识别受影响的用户操作路径。

## 选择证据

从已合入 PR 中的人工评审意见开始。核对最终差异，在对应修订上复现行为。记录最小失败用例、受影响的责任方和可观测结果。排除个人偏好、密钥、原始提示词和未经核实的报告。

## 确定归属

可机械检测的缺陷进入对应测试或门禁。只有依赖上下文判断的问题才加入评审技能。例如，检查协作室发起的任务是否与主对话共用所有者审批和执行账本。即使两个页面显示正确，第二套任务存储也会破坏这一保证。

## 验证变更

同时评审一个失败样例和一个合法样例。新规则应能识别缺陷，并允许已获授权的轻量修改。用 `pnpm exec vitest run scripts/doc-standard.spec.ts packages/skill/skill-filesystem/tests/skill-filesystem.spec.ts` 检查技能名称、本地链接和调用权限。按常规 PR 流程提交变更和证据。
