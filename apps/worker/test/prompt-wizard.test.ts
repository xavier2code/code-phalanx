import assert from "node:assert/strict";
import { BUILTIN_PROMPT_TEMPLATES, buildGuidedPrompt } from "@phalanx/shared";

assert.ok(BUILTIN_PROMPT_TEMPLATES.length >= 4);
for (const template of BUILTIN_PROMPT_TEMPLATES) {
  const prompt = buildGuidedPrompt({
    templateId: template.id,
    audience: "运营团队成员",
    scenario: "内部数据分析",
    sellingPoints: "支持按门店筛选\n异常指标需要提醒",
    pageStructure: "指标总览\n趋势分析\n明细",
    visualStyle: "专业克制",
    mustInclude: "保留品牌主色",
  });
  assert.match(prompt, /运营团队成员/);
  assert.match(prompt, /1\. 支持按门店筛选/);
  assert.match(prompt, /2\. 异常指标需要提醒/);
  assert.match(prompt, /保留品牌主色/);
  assert.doesNotMatch(prompt, /请制作.*演示站/);
  assert.match(prompt, /不要虚构/);
}
console.log("✓ 四类任务向导都生成包含目标用户、核心需求、页面结构与约束的中文提示词");

const fallback = buildGuidedPrompt({
  templateId: "not-found", audience: "", scenario: "", sellingPoints: "", pageStructure: "", visualStyle: "",
});
assert.match(fallback, /Web 应用开发/);
assert.match(fallback, /从项目材料与对话中提炼/);
console.log("✓ 空字段与未知模板有安全默认，不要求用户填写技术规格");
console.log("ALL PASSED");
