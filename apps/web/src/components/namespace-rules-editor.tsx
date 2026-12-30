import { Plus, X } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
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
  const lockedKeys = new Set(locked.map((item) => item.toLowerCase()));

  const addRule = () => {
    const rule = input.trim();
    if (!rule) return;
    if (!value.some((item) => item.toLowerCase() === rule.toLowerCase())) {
      onChange([...value, rule]);
    }
    setInput("");
  };

  return (
    <div className="space-y-2">
      {value.length > 0 ? (
        <ul className="space-y-1.5">
          {value.map((rule) => {
            const isLocked = lockedKeys.has(rule.toLowerCase());
            return (
              <li
                key={rule}
                className="flex items-center gap-2 rounded-md border border-border/60 bg-background/60 px-2 py-1.5"
              >
                <code className="min-w-0 flex-1 text-xs break-all">{rule}</code>
                {isLocked && <Badge variant="secondary">本次依赖</Badge>}
                {!isLocked && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={disabled}
                    onClick={() => onChange(value.filter((item) => item !== rule))}
                  >
                    <X />
                    移除
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-[11px] text-muted-foreground">暂无 Namespace 规则</p>
      )}
      <div className="flex gap-2">
        <Input
          value={input}
          disabled={disabled}
          placeholder={disabled ? "切换为“限定命名空间”后可编辑" : placeholder}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              addRule();
            }
          }}
        />
        <Button type="button" variant="outline" size="sm" disabled={disabled || !input.trim()} onClick={addRule}>
          <Plus />
          添加
        </Button>
      </div>
    </div>
  );
}
