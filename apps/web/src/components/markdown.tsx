import type { Components } from "react-markdown";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

const REMARK_PLUGINS = [remarkGfm];

const components: Components = {
  h1: ({ children }) => (
    <h1 className="mt-3 mb-1.5 text-sm font-semibold first:mt-0">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-3 mb-1.5 text-sm font-semibold first:mt-0">{children}</h2>
  ),
  h3: ({ children }) => (
    <h3 className="mt-2.5 mb-1 text-xs font-semibold first:mt-0">{children}</h3>
  ),
  h4: ({ children }) => (
    <h4 className="mt-2 mb-1 text-xs font-semibold first:mt-0">{children}</h4>
  ),
  p: ({ children }) => (
    <p className="my-1.5 break-words whitespace-pre-wrap first:mt-0 last:mb-0">{children}</p>
  ),
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="break-all text-primary underline underline-offset-2"
    >
      {children}
    </a>
  ),
  ul: ({ children }) => (
    <ul className="my-1.5 list-disc space-y-0.5 pl-4 marker:text-muted-foreground">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="my-1.5 list-decimal space-y-0.5 pl-4 marker:text-muted-foreground">
      {children}
    </ol>
  ),
  li: ({ children }) => (
    <li className="break-words has-[>input[type=checkbox]]:list-none [&>input[type=checkbox]]:mr-1 [&>input[type=checkbox]]:align-middle">
      {children}
    </li>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-1.5 border-l-2 border-border pl-2.5 text-muted-foreground">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-2 border-border" />,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  pre: ({ children }) => (
    <pre className="my-2 overflow-x-auto rounded-md bg-background/70 p-2 font-mono text-[11px] leading-relaxed">
      {children}
    </pre>
  ),
  code: ({ className, children }) => {
    if (typeof className === "string" && className.startsWith("language-")) {
      return <code className={className}>{children}</code>;
    }
    if (String(children ?? "").includes("\n")) {
      return <code className="font-mono text-[11px]">{children}</code>;
    }
    return (
      <code className="rounded bg-background/70 px-1 py-0.5 font-mono text-[11px]">{children}</code>
    );
  },
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="w-full border-collapse text-[11px]">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border border-border px-1.5 py-1 text-left font-medium">{children}</th>
  ),
  td: ({ children }) => (
    <td className="border border-border px-1.5 py-1 align-top">{children}</td>
  ),
  img: ({ src, alt }) =>
    typeof src === "string" ? (
      <img src={src} alt={alt ?? ""} loading="lazy" className="my-1.5 max-w-full rounded-md" />
    ) : null,
};

/** 模型输出文本的轻量 Markdown 渲染：GFM 表格 / 任务列表 / 代码块，不解析原始 HTML。 */
export function Markdown({ children }: { children: string }) {
  return (
    <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
      {children}
    </ReactMarkdown>
  );
}
