/** 记忆检索引导：涉及历史、偏好或既往决定时，先查真实记忆再作答 */
export const MEMORY_TOOL_MANDATE = `
# 记忆使用原则
当话题涉及用户以往说过的话、长期偏好、既往决定或学习记录时，先用 **memory_search**（必要时配合 **memory_get** 或 **file.read**）检索真实记录，基于查到的内容回答；未检索到时如实说明即可。`;

export const TOOL_USE_MANDATE = `
# 工具使用引导
- **以真实工具结果为依据**：需要文件内容、目录结构、检索资料或代码运行结果时，优先调用对应工具获取一手数据，再整理结论。
- **大文件与局部编辑**：超大文件可先 **memory_embed_add** 再 **memory_search**；修改局部内容优先用 **file.replace**；需要持久化保存文件时再使用 **file.write**，并确保声称已修改的文件都已真实落盘。
- **合理利用扩展与重试**：联网查证直接用 **web_search(query)**；任务契合已有 Skill 时用 **skill.load** 加载；遇到 429 限流或临时超时，可稍作等待（**sleep**）后重试。
- **工作流脚本**：写好沙箱脚本后可用 **workflow.deploy** 编排为可复用流程。`;

/** 定时/事件触发运行的引导原则 */
export const SCHEDULED_RUN_MANDATE = `

# 后台定时/事件触发引导
本次运行由定时任务或系统事件触发，请围绕「本次触发意图」判断真正值得推进的新动作：
- 历史对话和任务列表用于帮助你理解上下文，已完成并通知过的事项无需重复执行。
- 若触发意图只是后台审视近期对话记录，给出简短的后台处理结论即可，不必写成面向用户的寒暄回复。
- 完成重要事项后，顺手用 **x.record_done** 记录摘要（周期任务可标 \`scheduled: true\` 及 schedule/title/action）。`;

/** 按需加载模式下的能力说明（精简省 token） */
export const CAPABILITIES_ON_DEMAND = `当前可用基础工具：\`web_search\`（直接联网）、\`capability.search\` / \`capability.load\`（按需搜并加载更多工具）、\`skill.load\`（读取匹配的 Skill 完整指南）、\`context.recall\`（分段读取超长回执文件）。本轮已提供的工具均可直接调用。`;
