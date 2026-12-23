const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "json",
  css: "css",
  scss: "css",
  less: "css",
  html: "markup",
  htm: "markup",
  xml: "markup",
  svg: "markup",
  vue: "markup",
  md: "markdown",
  markdown: "markdown",
  py: "python",
  sql: "sql",
  yaml: "yaml",
  yml: "yaml",
  go: "go",
  rs: "rust",
  kt: "kotlin",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  hpp: "cpp",
  graphql: "graphql",
  gql: "graphql",
};

/**
 * 只根据路径决定展示语言，不执行或读取文件。
 * 映射限制在 prism-react-renderer 的内置语法集合；未包含的语言返回 null，
 * 由 CodeBlock 回退为普通等宽文本，避免把未知 grammar 当成高亮成功。
 */
export function codeLanguageForPath(filePath: string): string | null {
  const base = filePath.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  const ext = base.includes(".") ? base.split(".").pop()! : "";
  return LANGUAGE_BY_EXTENSION[ext] ?? null;
}

export const MAX_HIGHLIGHT_CHARS = 200_000;
export const MAX_HIGHLIGHT_LINES = 5_000;

export function shouldHighlightCode(code: string, filePath: string): boolean {
  return codeLanguageForPath(filePath) !== null && code.length <= MAX_HIGHLIGHT_CHARS && code.split("\n").length <= MAX_HIGHLIGHT_LINES;
}
