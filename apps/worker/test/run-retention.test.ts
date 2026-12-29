/** 运行历史保留策略的纯函数测试。 */
import assert from "node:assert/strict";
import {
  DETAIL_EVENT_KINDS,
  RUN_ARTIFACT_RETENTION_DAYS,
  RUN_DETAIL_EVENT_RETENTION_DAYS,
  RUN_SESSION_ENTRY_RETENTION_DAYS,
  SHARE_RETENTION_GRACE_DAYS,
  isDetailEventKind,
} from "../src/run-retention-policy";

assert.deepEqual([...DETAIL_EVENT_KINDS].sort(), ["text_delta", "thinking_delta", "tool_activity"].sort());
for (const kind of DETAIL_EVENT_KINDS) assert.equal(isDetailEventKind(kind), true);
for (const kind of ["message", "status", "stage", "usage", "error", "compaction", "turn", "files"]) {
  assert.equal(isDetailEventKind(kind), false, `${kind} 必须长期保留`);
}
assert.equal(RUN_DETAIL_EVENT_RETENTION_DAYS, 30);
assert.equal(RUN_SESSION_ENTRY_RETENTION_DAYS, 30);
assert.equal(RUN_ARTIFACT_RETENTION_DAYS, 90);
assert.equal(SHARE_RETENTION_GRACE_DAYS, 30);
console.log("run-retention-policy: ok");
