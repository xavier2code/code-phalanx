import { diffLines } from "diff";
import { useMemo } from "react";
import { cn } from "@/lib/utils";

export function DiffView({ before, after }: { before: string; after: string }) {
  const parts = useMemo(() => diffLines(before, after), [before, after]);
  return (
    <pre className="overflow-x-auto rounded-lg bg-muted p-3 font-mono text-[11px] leading-relaxed">
      {parts.flatMap((part, index) => {
        const lines = part.value.split("\n");
        if (lines.at(-1) === "") lines.pop();
        return lines.map((line, lineIndex) => (
          <div
            key={`${index}-${lineIndex}`}
            className={cn(
              "min-w-max whitespace-pre-wrap break-all",
              part.added && "bg-success/15 text-foreground",
              part.removed && "bg-destructive/10 text-destructive",
            )}
          >
            <span className={cn("mr-2 inline-block w-4 select-none", part.added ? "text-success" : part.removed ? "text-destructive" : "opacity-60")}>{part.added ? "+" : part.removed ? "−" : " "}</span>
            {line || " "}
          </div>
        ));
      })}
    </pre>
  );
}
