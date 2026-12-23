/** Shared project and collaboration role vocabulary. */
/** Role patterns for explicit addressing and established rosters. */
export const skills = {
  translator: /翻译|译成|译为|译者|英译|中译|\btranslat(?:e|ion|or)\b/iu,
  editor: /编辑|改写|润色|校对|精简|修订|\b(?:edit(?:or)?|revise|rewrite|proofread|polish)\b/iu,
  reviewer: /评审|审查|审阅|审稿|核查|\b(?:review(?:er)?|critique|audit)\b/iu,
  researcher: /调研|研究|检索|查找|搜集|收集资料|\b(?:research(?:er)?|investigate|find sources)\b/iu,
  developer: /编程|开发|实现|修复|写代码|写测试|\b(?:develop(?:er)?|programmer|code|implement|debug|fix)\b/iu,
  analyst: /数据分析|分析数据|统计|\b(?:analyst|analy[sz]e data|statistics)\b/iu,
  writer: /写作|写手|撰写|起草|创作|文案|写一|写份|写篇|\b(?:writ(?:e|er|ing)|draft|compose|author|copywriter)\b/iu,
}

/** Supported project role. */
export type Skill = keyof typeof skills
// Only verbs select an operation. Role names and subjects such as "code" can describe a member.
const actions: Record<Skill, RegExp> = {
  translator: /翻译|译成|译为|英译|中译|\btranslate\b/iu,
  editor: /编辑|改写|润色|校对|精简|修订|\b(?:edit|revise|rewrite|proofread|polish)\b/iu,
  reviewer: /评审|审查|审阅|审稿|核查|\b(?:review|critique|audit)\b/iu,
  researcher: /调研|研究|检索|查找|搜集|收集资料|\b(?:research|investigate|find sources)\b/iu,
  developer: /编程|开发|实现|修复|写代码|写测试|^code\b|\b(?:develop|implement|debug|fix|write (?:code|tests?))\b/iu,
  analyst: /数据分析|分析数据|统计|\banaly[sz]e data\b/iu,
  writer: /写作|撰写|起草|创作|写一|写份|写篇|\b(?:write|compose)\b|^draft\b/iu,
}
/**
 * Classify the first requested operation. Prefer a specialized verb over generic writing.
 * @param text - Owner's original message.
 * @returns A supported work type or no match.
 */
export function routeTask(text: string): Skill | undefined {
  const request = text.trimStart().replace(/^(?:please\s+)?(?:(?:could|can|would|will)\s+you\s+)?(?:please\s+)?/iu, '')
  let first: Skill | undefined
  let offset = Infinity
  for (const skill of Object.keys(actions) as Skill[]) {
    const at = request.search(actions[skill])
    if (at >= 0 && at < offset) {
      first = skill
      offset = at
    }
  }
  return first
}
