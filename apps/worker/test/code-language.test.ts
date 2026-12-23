import assert from "node:assert/strict";
import { codeLanguageForPath, MAX_HIGHLIGHT_CHARS, MAX_HIGHLIGHT_LINES, shouldHighlightCode } from "../../web/src/components/workbench/code-language";

assert.equal(codeLanguageForPath("src/App.tsx"), "tsx");
assert.equal(codeLanguageForPath("src/index.ts"), "typescript");
assert.equal(codeLanguageForPath("C:\\repo\\main.jsx"), "jsx");
assert.equal(codeLanguageForPath("config.JSON"), "json");
assert.equal(codeLanguageForPath("README.md"), "markdown");
assert.equal(codeLanguageForPath("unknown.txt"), null);
assert.equal(codeLanguageForPath("script.sh"), null, "未内置的 grammar 明确回退，不假装高亮");
console.log("✓ TS / TSX / JS / JSON / Markdown 等后缀映射正确，未知格式安全回退");

assert.equal(shouldHighlightCode("const x = 1", "a.ts"), true);
assert.equal(shouldHighlightCode("x".repeat(MAX_HIGHLIGHT_CHARS + 1), "a.ts"), false);
assert.equal(shouldHighlightCode("x\n".repeat(MAX_HIGHLIGHT_LINES + 1), "a.ts"), false);
assert.equal(shouldHighlightCode("plain", "a.txt"), false);
console.log("✓ 超过字符 / 行数阈值与未识别格式不做 tokenize");
console.log("ALL PASSED");
