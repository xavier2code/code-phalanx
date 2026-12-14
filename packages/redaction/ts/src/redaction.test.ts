import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isPathBlocked, redactText } from "./index.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const golden = JSON.parse(
  readFileSync(path.resolve(here, "../../rules/golden-vectors.json"), "utf8"),
) as {
  blockedPaths: string[];
  allowedPaths: string[];
  textCases: Array<{
    name: string;
    input: string;
    expectContains: string;
    expectNotContains: string;
  }>;
};

test("golden blocked and allowed paths", () => {
  for (const p of golden.blockedPaths) {
    assert.equal(isPathBlocked(p), true, `expected blocked: ${p}`);
  }
  for (const p of golden.allowedPaths) {
    assert.equal(isPathBlocked(p), false, `expected allowed: ${p}`);
  }
});

test("golden secret text redaction", () => {
  for (const tc of golden.textCases) {
    const res = redactText(tc.input);
    assert.ok(res.redactedCount > 0, `${tc.name}: expected redaction`);
    assert.ok(res.text.includes(tc.expectContains), `${tc.name}: missing ${tc.expectContains}`);
    assert.ok(!res.text.includes(tc.expectNotContains), `${tc.name}: leaked ${tc.expectNotContains}`);
  }
});
