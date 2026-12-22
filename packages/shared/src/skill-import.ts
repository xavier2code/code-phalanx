/** 公开 GitHub 技能仓库输入规范化；不接受本地路径、SSH、userinfo 或带凭据的查询参数。 */
export function normalizeSkillSource(input: string): string | null {
  const value = input.trim();
  if (!value || value.length > 500) return null;
  const shorthand = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.exec(value);
  if (shorthand) return `https://github.com/${value}`;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    if (url.hostname !== "github.com" && url.hostname !== "www.github.com") return null;
    if (url.username || url.password || url.search || url.hash || url.port) return null;
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments.length < 2) return null;
    if (segments.some((s) => s === "." || s === "..")) return null;
    return `https://github.com/${segments.join("/")}`;
  } catch {
    return null;
  }
}

export interface SkillImportCandidate {
  name: string;
  description: string;
  path: string;
}
