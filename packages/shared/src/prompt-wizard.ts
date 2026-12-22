export interface BuiltinPromptTemplate {
  id: string;
  name: string;
  description: string;
  focus: string;
  defaultAudience: string;
  defaultScenario: string;
  defaultSections: string;
  defaultStyle: string;
}

/** 内置模板只是 Agent 任务的起点；项目自定义模板存 prompt_templates，不写进代码。 */
export const BUILTIN_PROMPT_TEMPLATES: readonly BuiltinPromptTemplate[] = [
  {
    id: "web-app",
    name: "Web 应用开发",
    description: "围绕用户目标构建完整、可交互的 Web 应用",
    focus: "以用户任务为主线组织页面和状态，核心流程必须可以实际操作；优先交付完整、清晰的最小可用流程，而不是静态宣传页",
    defaultAudience: "需要在线完成业务流程的用户",
    defaultScenario: "Web 应用、客户门户或在线服务",
    defaultSections: "价值与使用入口\n核心工作流程\n关键功能与数据\n结果反馈与下一步",
    defaultStyle: "现代、可信、界面层级清楚，突出主流程与即时反馈",
  },
  {
    id: "internal-tool",
    name: "内部协作工具",
    description: "为团队构建运营、管理、审批或协作工作台",
    focus: "围绕团队角色、待办和操作流程设计；状态、权限、异常与结果反馈要明确，让成员能够协同完成任务",
    defaultAudience: "需要协同处理内部业务的团队成员",
    defaultScenario: "内部运营、管理、审批或协作工具",
    defaultSections: "工作台与待办\n核心操作流程\n状态与权限反馈\n历史记录与设置",
    defaultStyle: "高效、紧凑、易扫描，适合重复使用与多任务处理",
  },
  {
    id: "data-dashboard",
    name: "数据分析看板",
    description: "用指标、趋势、筛选和明细支持团队决策",
    focus: "每个图表都要回答一个业务问题；先给结论，再展示依据，提供可用的筛选、对比和明细查看",
    defaultAudience: "需要理解数据并做决策的团队",
    defaultScenario: "运营分析、项目监控或管理汇报",
    defaultSections: "核心指标总览\n趋势与结构分析\n筛选与明细\n结论与行动",
    defaultStyle: "清晰、理性、数据密集但不拥挤，重要指标可交互筛选",
  },
  {
    id: "interactive-demo",
    name: "交互原型与演示",
    description: "快速验证方案、产品流程或客户交互原型",
    focus: "用可交互流程讲清价值主张、场景痛点和核心功能；原型应便于评审和继续迭代，而不是静态幻灯片",
    defaultAudience: "需要快速理解方案或产品价值的用户",
    defaultScenario: "方案验证、客户演示或原型评审",
    defaultSections: "价值主张\n场景与痛点\n核心功能交互\n数据或案例\n行动引导",
    defaultStyle: "有表现力但不妨碍操作，突出关键流程与反馈",
  },
] as const;

export interface PromptWizardInput {
  templateId: string;
  audience: string;
  scenario: string;
  sellingPoints: string;
  pageStructure: string;
  visualStyle: string;
  mustInclude?: string;
}

function lines(text: string): string[] {
  return text.split("\n").map((line) => line.trim()).filter(Boolean);
}

/** 纯函数：浏览器预览与最终应用共用同一份结果，不依赖 Node API。 */
export function buildGuidedPrompt(input: PromptWizardInput): string {
  const template = BUILTIN_PROMPT_TEMPLATES.find((t) => t.id === input.templateId) ?? BUILTIN_PROMPT_TEMPLATES[0]!;
  const sections = lines(input.pageStructure);
  const points = lines(input.sellingPoints);
  const extra = lines(input.mustInclude ?? "");
  return [
    `请在当前项目中构建一个「${template.name}」类型的中文可交互应用或原型。`,
    "",
    `目标用户：${input.audience.trim() || template.defaultAudience}`,
    `使用场景：${input.scenario.trim() || template.defaultScenario}`,
    `实现重点：${template.focus}。`,
    "",
    "核心需求与功能：",
    ...(points.length ? points.map((p, i) => `${i + 1}. ${p}`) : ["1. 请从项目材料与对话中提炼最重要的需求，不要编造事实或数据"]),
    "",
    "建议页面结构：",
    ...(sections.length ? sections.map((s, i) => `${i + 1}. ${s}`) : ["1. 根据材料与任务目标自行组织清晰、完整的页面结构"]),
    "",
    `视觉风格：${input.visualStyle.trim() || template.defaultStyle}。`,
    ...(extra.length ? ["", "必须包含或遵守：", ...extra.map((x) => `- ${x}`)] : []),
    "",
    "优先使用项目材料与历史对话中的真实内容；信息不足的地方用明确可替换的示例内容，不要虚构客户名称、案例、认证或经营数据。交付物需要有实际可用的交互，并在完成后自行检查构建。",
  ].join("\n");
}
