import { Highlight, themes } from "prism-react-renderer";
import { useTheme } from "next-themes";
import { codeLanguageForPath, shouldHighlightCode } from "./code-language";

interface CodeBlockProps {
  code: string;
  filePath: string;
}

/** 大文件 / 未识别格式不做 tokenize，保留原始排版并允许横向滚动。 */
function PlainCode({ code }: { code: string }) {
  return (
    <pre className="min-h-full w-max min-w-full rounded-lg bg-muted/40 p-3 font-mono text-[11px] leading-relaxed whitespace-pre">
      <code>{code}</code>
    </pre>
  );
}

/**
 * 只读代码高亮：Prism 只生成 React 节点，不使用 HTML 注入，也不修改原文。
 * 下载、复制和 Diff 仍使用 FilePreview 加载的原始文本。
 */
export function CodeBlock({ code, filePath }: CodeBlockProps) {
  const { resolvedTheme, theme } = useTheme();
  const language = codeLanguageForPath(filePath);
  if (!language || !shouldHighlightCode(code, filePath)) return <PlainCode code={code} />;
  const isDark = (resolvedTheme ?? theme) !== "light";
  // Prism 末尾额外空行会让行号多一行；只移除展示用终止换行，不改 source state。
  const displayCode = code.endsWith("\n") ? code.slice(0, -1) : code;

  return (
    <div className="min-h-full min-w-0 overflow-x-auto rounded-lg bg-muted/40 p-3">
      <Highlight code={displayCode} language={language} theme={isDark ? themes.vsDark : themes.vsLight}>
        {({ tokens, getLineProps, getTokenProps }) => (
          <pre className="w-max min-w-full font-mono text-[11px] leading-relaxed whitespace-pre">
            <code className="table border-spacing-0">
              {tokens.map((line, index) => (
                <div {...getLineProps({ line, key: index })} className="table-row" key={index}>
                  <span aria-hidden="true" className="table-cell w-10 min-w-10 select-none pr-4 text-right text-muted-foreground/45 tabular-nums">
                    {index + 1}
                  </span>
                  <span className="table-cell pr-2">
                    {line.map((token, key) => <span {...getTokenProps({ token, key })} key={key} />)}
                    {line.every((token) => token.empty) ? "\u200b" : null}
                  </span>
                </div>
              ))}
            </code>
          </pre>
        )}
      </Highlight>
    </div>
  );
}
