/** RunStream 展示限量：默认只展示最近几轮，用户可展开全部。 */
export const RUN_HISTORY_TURNS = 3;

export interface RunHistoryEntry {
  turnSeq: number;
}

export function limitRunHistory<T extends RunHistoryEntry>(
  entries: readonly T[],
  showAll = false,
): { displayedEntries: T[]; hiddenEntryCount: number } {
  if (showAll) return { displayedEntries: [...entries], hiddenEntryCount: 0 };
  const turns = [...new Set(entries.map((entry) => entry.turnSeq))];
  const shownTurns = new Set(turns.slice(-RUN_HISTORY_TURNS));
  const displayedEntries = entries.filter((entry) => shownTurns.has(entry.turnSeq));
  return { displayedEntries, hiddenEntryCount: entries.length - displayedEntries.length };
}
