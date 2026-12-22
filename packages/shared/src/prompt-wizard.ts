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

/** 内置模板只是向导的起点；项目自定义模板存 prompt_templates，不写进代码。 */
export const BUILTIN_PROMPT_TEMPLATES: readonly BuiltinPromptTemplate[] = [
  {
    id: "customer-proposal",
    name: "客户方案演示",
    description: "面向客户讲清痛点、方案、收益与下一步",
    focus: "以客户业务价值为主线，避免堆砌产品功能；清楚呈现现状痛点、解决思路、量化收益和行动建议",
    defaultAudience: "潜在客户的管理者与业务负责人",
    defaultScenario: "售前方案介绍或客户拜访",
    defaultSections: "客户现状与痛点\n方案总览\n三个核心卖点\n实施路径与预期收益\n下一步行动",
    defaultStyle: "专业、可信、克制，突出关键数字与结论",
  },
  {
    id: "product-intro",
    name: "产品介绍",
    description: "展示产品定位、核心功能与差异化优势",
    focus: "先说明产品为谁解决什么问题，再用场景串联功能；差异化优势要具体，不写成通用宣传语",
    defaultAudience: "第一次了解该产品的潜在客户",
    defaultScenario: "产品宣讲、官网落地页或展会演示",
    defaultSections: "一句话产品定位\n目标用户与使用场景\n核心功能演示\n差异化优势\n客户案例或效果\n体验入口",
    defaultStyle: "现代、直观、有产品感，多用真实界面与场景化表达",
  },
  {
    id: "data-report",
    name: "数据汇报",
    description: "用指标、趋势和结论讲清业务进展",
    focus: "每个图表都要回答一个业务问题；先给结论，再展示依据，避免只有图表没有判断",
    defaultAudience: "业务团队与管理层",
    defaultScenario: "阶段复盘、经营分析或项目汇报",
    defaultSections: "核心结论\n关键指标总览\n趋势与结构分析\n问题与原因\n下一步计划",
    defaultStyle: "清晰、理性、数据密集但不拥挤，重要指标可交互筛选",
  },
  {
    id: "event-page",
    name: "活动落地页",
    description: "讲清活动亮点、议程与参与方式",
    focus: "让访客快速理解活动价值、时间地点和参与方式；重点信息在首屏可见，议程与嘉宾易于浏览",
    defaultAudience: "潜在参会者或活动客户",
    defaultScenario: "发布会、沙龙、培训或市场活动",
    defaultSections: "活动主题与亮点\n时间地点\n嘉宾或议程\n适合谁参加\n报名或咨询入口",
    defaultStyle: "有氛围感但不影响阅读，突出时间、地点与行动按钮",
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
    `请制作一个「${template.name}」类型的中文可交互演示站。`,
    "",
    `目标受众：${input.audience.trim() || template.defaultAudience}`,
    `使用场景：${input.scenario.trim() || template.defaultScenario}`,
    `创作重点：${template.focus}。`,
    "",
    "核心信息与卖点：",
    ...(points.length ? points.map((p, i) => `${i + 1}. ${p}`) : ["1. 请从已上传材料中提炼最重要的信息，不要编造事实或数据"]),
    "",
    "建议页面结构：",
    ...(sections.length ? sections.map((s, i) => `${i + 1}. ${s}`) : ["1. 根据材料与演示目标自行组织清晰、完整的页面结构"]),
    "",
    `视觉风格：${input.visualStyle.trim() || template.defaultStyle}。`,
    ...(extra.length ? ["", "必须包含或遵守：", ...extra.map((x) => `- ${x}`)] : []),
    "",
    "优先使用上传材料中的真实内容；材料不足的地方用明确可替换的示例内容，不要虚构客户名称、案例、认证或经营数据。页面需要有实际可用的交互，并在完成后自行检查构建。",
  ].join("\n");
}
