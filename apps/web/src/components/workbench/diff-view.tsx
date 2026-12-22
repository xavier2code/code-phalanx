import { diffLines } from "diff";
import { useMemo } from "react";
import { cn } from "@/lib/utils";

export function DiffView({ before, after }: { before: string; after: string }) {
  const parts = useMemo(() => diffLines(before, after), [before, after]);
  return (
    <pre className="max-h-full min-h-0 overflow-auto rounded-lg bg-muted/40 p-3 font-mono text-[11px] leading-relaxed">
      {parts.flatMap((part, index) => {
        const lines = part.value.split("\n");
        if (lines.at(-1) === "") lines.pop();
        return lines.map((line, lineIndex) => (
          <div
            key={`${index}-${lineIndex}`}
            className={cn(
              "min-w-max whitespace-pre-wrap break-all",
              part.added && "bg-success/15 text-success",
              part.removed && "bg-destructive/10 text-destructive",
            )}
          >
            <span className="mr-2 inline-block w-4 select-none opacity-60">{part.added ? "+" : part.removed ? "−" : " "}</span>
            {line || " "}
          </div>
        ));
      })}
    </pre>
  );
}
