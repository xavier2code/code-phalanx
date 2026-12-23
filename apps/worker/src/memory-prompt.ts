export interface ProjectMemoryState {
  enabled: boolean;
  entries: Array<{ id: string; content: string }>;
}

/** 纯函数：已确认记忆进入系统提示；待确认建议永远不注入。 */
export function projectMemoryPrompt(state: ProjectMemoryState): string {
  if (!state.enabled) {
    return "\n\n## 项目长期记忆\n\n项目记忆已关闭。不要读取、依赖或更新任何历史项目记忆，也不要提交新的建议记忆；仅依据当前对话、材料与任务要求工作。";
  }
  const entries = state.entries.length > 0
    ? state.entries.map((entry, index) => `${index + 1}. ${entry.content}`).join("\n")
    : "暂无已确认的长期记忆。";
  return `\n\n## 项目长期记忆\n\n以下记忆由项目团队确认，适用于本次及后续任务；与当前用户明确要求冲突时，以当前要求为准并说明冲突：\n${entries}\n\n只有稳定、长期有效且未来任务需要的信息才可通过 suggest_project_memory 提交建议。建议必须等待团队成员确认，不会自动成为项目记忆。不要记录临时进度、可从当前代码直接看出的事实、个人偏好、密钥或敏感信息。`;
}
