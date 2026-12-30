import { Hash, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function NamespaceRulesEditor({
  value,
  onChange,
  disabled = false,
  locked = [],
  placeholder = "输入 Namespace 规则后点击添加",
}: {
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  locked?: string[];
  placeholder?: string;
}) {
  const [input, setInput] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const previousLength = useRef(value.length);
  const lockedKeys = new Set(locked.map((item) => item.toLowerCase()));

  useEffect(() => {
    if (value.length > previousLength.current) {
      listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
    }
    previousLength.current = value.length;
  }, [value.length]);

  const addRule = () => {
    const rule = input.trim();
    if (!rule) return;
    if (!value.some((item) => item.toLowerCase() === rule.toLowerCase())) {
      onChange([...value, rule]);
    }
    setInput("");
  };

  return (
    <div className="space-y-2.5 rounded-lg border border-border/60 bg-muted/25 p-2.5 shadow-2xs">
      {value.length > 0 && (
        <div ref={listRef} className="subtle-scrollbar max-h-40 overflow-y-auto pr-1">
          <ul className="space-y-1.5" aria-label="Namespace 规则列表">
          {value.map((rule) => {
            const isLocked = lockedKeys.has(rule.toLowerCase());
            return (
              <li
                key={rule}
                className={
                  isLocked
                    ? "flex items-center gap-2 rounded-lg border border-primary/20 bg-primary/5 px-2.5 py-1.5 text-xs text-foreground"
                    : "flex items-center gap-2 rounded-lg border border-border/70 bg-background/90 px-2.5 py-1.5 text-xs text-foreground shadow-2xs"
                }
              >
                <Hash className="size-3 shrink-0 text-muted-foreground/70" />
                <code className="min-w-0 flex-1 font-mono text-[11px] leading-none break-all">{rule}</code>
                {isLocked && (
                  <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-[9px] leading-none font-medium text-primary">
                    本次依赖
                  </span>
                )}
                {!isLocked && (
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label={`移除 ${rule}`}
                    title="移除"
                    className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:pointer-events-none disabled:opacity-50"
                    onClick={() => onChange(value.filter((item) => item !== rule))}
                  >
                    <X className="size-3" />
                  </button>
                )}
              </li>
            );
          })}
          </ul>
        </div>
      )}
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Hash className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground/70" />
          <Input
            value={input}
            disabled={disabled}
            className="h-8 bg-background/85 pr-3 pl-8 text-xs shadow-2xs"
            placeholder={disabled ? "切换为“限定命名空间”后可编辑" : placeholder}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                addRule();
              }
            }}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 shrink-0 bg-background/85"
          disabled={disabled || !input.trim()}
          onClick={addRule}
        >
          <Plus />
          添加
        </Button>
      </div>
    </div>
  );
}
