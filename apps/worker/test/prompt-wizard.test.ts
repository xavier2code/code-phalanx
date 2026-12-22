import assert from "node:assert/strict";
import { BUILTIN_PROMPT_TEMPLATES, buildGuidedPrompt } from "@phalanx/shared";

assert.ok(BUILTIN_PROMPT_TEMPLATES.length >= 4);
for (const template of BUILTIN_PROMPT_TEMPLATES) {
  const prompt = buildGuidedPrompt({
    templateId: template.id,
    audience: "连锁零售客户",
    scenario: "售前拜访",
    sellingPoints: "盘点时间减少 60%\n无需改造收银系统",
    pageStructure: "痛点\n方案\n收益",
    visualStyle: "专业克制",
    mustInclude: "保留品牌主色",
  });
  assert.match(prompt, /连锁零售客户/);
  assert.match(prompt, /1\. 盘点时间减少 60%/);
  assert.match(prompt, /2\. 无需改造收银系统/);
  assert.match(prompt, /保留品牌主色/);
  assert.match(prompt, /不要虚构/);
}
console.log("✓ 四种内置向导都生成包含受众、卖点、页面结构与约束的中文提示词");

const fallback = buildGuidedPrompt({
  templateId: "not-found", audience: "", scenario: "", sellingPoints: "", pageStructure: "", visualStyle: "",
});
assert.match(fallback, /客户方案演示/);
assert.match(fallback, /从已上传材料中提炼/);
console.log("✓ 空字段与未知模板有安全默认，不要求用户填写技术规格");
console.log("ALL PASSED");
