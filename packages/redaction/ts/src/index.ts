import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

interface PathBlacklistConfig {
  exactNames: string[];
  prefixes: string[];
  extensions: string[];
  pathSegments: string[];
  nameContains: string[];
}

interface SecretPatternRule {
  type: string;
  regex: string;
}

interface SecretPatternsConfig {
  patterns: SecretPatternRule[];
}

export interface RedactResult {
  text: string;
  redactedCount: number;
  matchedTypes: string[];
}

const here = path.dirname(fileURLToPath(import.meta.url));
const rulesDir = path.resolve(here, "../../rules");

const pathBlacklist: PathBlacklistConfig = JSON.parse(
  readFileSync(path.join(rulesDir, "path-blacklist.json"), "utf8"),
);

const secretPatternsConfig: SecretPatternsConfig = JSON.parse(
  readFileSync(path.join(rulesDir, "secret-patterns.json"), "utf8"),
);

const compiledPatterns = secretPatternsConfig.patterns.map((p) => ({
  type: p.type,
  re: new RegExp(p.regex, "g"),
}));

export function isPathBlocked(rawPath: string): boolean {
  const normalized = rawPath.replace(/\\/g, "/").toLowerCase();
  const base = path.posix.basename(normalized);

  if (pathBlacklist.exactNames.some((n) => base === n.toLowerCase())) return true;
  if (pathBlacklist.prefixes.some((p) => base.startsWith(p.toLowerCase()))) return true;
  if (pathBlacklist.extensions.some((ext) => base.endsWith(ext.toLowerCase()))) return true;
  if (
    pathBlacklist.pathSegments.some((seg) =>
      normalized.includes(seg.replace(/\\/g, "/").toLowerCase()),
    )
  ) {
    return true;
  }
  if (pathBlacklist.nameContains.some((tok) => base.includes(tok.toLowerCase()))) return true;
  return false;
}

export function redactText(input: string): RedactResult {
  let text = input;
  let redactedCount = 0;
  const matched = new Set<string>();

  for (const { type, re } of compiledPatterns) {
    re.lastIndex = 0;
    const matches = text.match(re);
    if (!matches || matches.length === 0) continue;
    redactedCount += matches.length;
    matched.add(type);
    text = text.replace(re, `[REDACTED:${type}]`);
  }

  return {
    text,
    redactedCount,
    matchedTypes: [...matched],
  };
}
