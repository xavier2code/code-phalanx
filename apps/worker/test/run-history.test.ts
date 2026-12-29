import assert from "node:assert/strict";
import { limitRunHistory, RUN_HISTORY_TURNS } from "@phalanx/shared";

const entries = [
  { id: "a", turnSeq: 0 },
  { id: "b", turnSeq: 0 },
  { id: "c", turnSeq: 1 },
  { id: "d", turnSeq: 2 },
  { id: "e", turnSeq: 2 },
  { id: "f", turnSeq: 3 },
];

const limited = limitRunHistory(entries);
assert.deepEqual(limited.displayedEntries.map((entry) => entry.id), ["c", "d", "e", "f"], "默认只保留最近 3 轮");
assert.equal(limited.hiddenEntryCount, 2, "更早的两条被折叠");
assert.equal(RUN_HISTORY_TURNS, 3);

const all = limitRunHistory(entries, true);
assert.equal(all.displayedEntries.length, entries.length);
assert.equal(all.hiddenEntryCount, 0);
assert.deepEqual(limitRunHistory([]), { displayedEntries: [], hiddenEntryCount: 0 });
console.log("run-history: ok");
