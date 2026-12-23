export interface ProjectMemoryState {
  enabled: boolean;
  entries: Array<{ id: string; content: string }>;
}

export interface PersonalMemoryState {
  enabled: boolean;
  /** 已按作用域过滤后的条目：共享项目只有 shared，自己的项目有全部 */
  entries: Array<{ id: string; content: string; scope: "private" | "shared" }>;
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

/**
 * 个人记忆注入规则（隐私边界在这里强制）：
 * - 关闭：不注入任何内容，并明确禁止模型假设或「沿用」个人偏好。
 * - 开启但当前项目没有可用条目：说明当前没有个人偏好，不猜测。
 * - 开启有条目：这些是「发起本次运行的人」的偏好，不是项目团队的约定，优先级低于项目记忆与当前要求。
 */
export function personalMemoryPrompt(state: PersonalMemoryState): string {
  if (!state.enabled) {
    return "\n\n## 个人记忆\n\n发起本次运行的用户没有启用个人记忆。不要假设、推断或声称沿用任何个人偏好；只依据当前对话、材料、项目记忆与任务要求工作。";
  }
  if (state.entries.length === 0) {
    return "\n\n## 个人记忆\n\n发起本次运行的用户已启用个人记忆，但当前没有适用于本项目的条目。不要猜测个人偏好。";
  }
  const entries = state.entries.map((entry, index) => `${index + 1}. ${entry.content}`).join("\n");
  return `\n\n## 个人记忆\n\n以下是发起本次运行的用户自己的长期偏好（由本人手动维护），不是项目团队的约定。与当前明确要求或项目记忆冲突时，以当前要求和项目记忆为准：\n${entries}\n\n这些偏好只用于让交付更符合这位用户的习惯，不要把它们写进页面内容、代码注释、项目记忆建议或对其他成员的说明中。个人记忆只能由本人在个人中心维护，不要建议修改，也不要推断出新的个人偏好。`;
}

/** 项目记忆在前（团队约定优先级更高），个人记忆在后。 */
export function combinedMemoryPrompt(project: ProjectMemoryState, personal: PersonalMemoryState): string {
  return projectMemoryPrompt(project) + personalMemoryPrompt(personal);
}
