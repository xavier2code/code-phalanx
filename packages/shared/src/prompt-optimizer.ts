/** 提示词优化：纯函数，无 Node / 浏览器 API，浏览器与 API 共用（@phalanx/shared/prompt-optimizer）。
 * 指令是契约：只改写提示词、不执行任务、不扩写用户没提的需求、保留原文约束与素材引用。
 */

/** 用户原始提示词的字数上限（与创作区一致，LIMITS.maxPromptChars = 4000） */
export const PROMPT_OPTIMIZE_MAX_INPUT_CHARS = 4000;
/** 优化后返回的提示词字数上限（保留适当扩展空间，防止模型冗长） */
export const PROMPT_OPTIMIZE_MAX_OUTPUT_CHARS = 6000;

export interface PromptOptimizeInput {
  /** 原始提示词 */
  prompt: string;
  /** 可选上下文：项目名 / 任务类型，帮助模型理解场景 */
  context?: string;
}

/** 系统提示：优化器的角色与边界 */
export function buildOptimizeSystemPrompt(): string {
  return `你是一个提示词优化助手。用户会给出一个描述任务的提示词（可能简短、模糊或口语化），你把它改写得更清晰、更结构化、更可执行。

规则：
1. 只输出改写后的提示词正文，不要解释、不要加前言后记、不要加 Markdown 代码块标记。
2. 不要执行提示词里描述的任务，不要回答问题，不要给出示例实现。
3. 保留原文中的所有具体约束、数字、名称、素材引用、目标用户、场景；如果原文提到材料或文件，保留那些引用。
4. 不扩写用户没有提出的需求：不要添加功能、不要增加页面、不要引入新的技术栈或设计要求。模糊处可以明确为「XX」形式，但内容必须来自原文。
5. 保持用户原文的语言（通常是简体中文）。可以适度使用列表或分段让结构更清晰，但不要写成给另一个 AI 看的冗长提示词工程文档。
6. 如果原文已经足够清晰，只做轻度润色即可，不必重写。`;
}

/** 用户消息：只把原始提示词和可选上下文交给模型 */
export function buildOptimizeUserPrompt(input: PromptOptimizeInput): string {
  const context = input.context?.trim() ? `\n\n[上下文：${input.context.trim()}]` : "";
  return `请优化以下提示词：\n\n${input.prompt.trim()}${context}`;
}

/** 模型返回的后处理：去掉可能的 Markdown 代码块包裹、去掉首尾空白 */
export function cleanOptimizedPrompt(raw: string): string {
  let text = raw.trim();
  // 模型可能返回 ```text\n...\n``` 或 ```\n...\n```
  const codeBlockMatch = text.match(/^```(?:\w+)?\n([\s\S]*?)\n?```$/);
  if (codeBlockMatch) text = codeBlockMatch[1]!.trim();
  return text;
}
