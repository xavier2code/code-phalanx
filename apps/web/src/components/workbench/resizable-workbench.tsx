import { Eye, GitBranch, Sparkles } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type WorkbenchPanel = "tree" | "create" | "preview";

interface Props {
  projectId: string;
  left: ReactNode;
  center: ReactNode;
  right: ReactNode;
  activePanel: WorkbenchPanel;
  onPanelChange: (panel: WorkbenchPanel) => void;
}

function useDesktop(): boolean {
  const [desktop, setDesktop] = useState(() => window.matchMedia("(min-width: 1280px)").matches);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 1280px)");
    const update = () => setDesktop(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return desktop;
}

function ResizeHandle() {
  return (
    <PanelResizeHandle
      className="group relative w-px shrink-0 bg-border outline-none hover:bg-primary/60 focus-visible:bg-primary"
      hitAreaMargins={{ coarse: 12, fine: 5 }}
      aria-label="拖动调整面板宽度"
    >
      <span className="absolute top-1/2 left-1/2 h-10 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-muted-foreground/20 group-hover:bg-primary/70" />
    </PanelResizeHandle>
  );
}

export function ResizableWorkbench({ projectId, left, center, right, activePanel, onPanelChange }: Props) {
  const desktop = useDesktop();
  if (desktop) {
    return (
      <PanelGroup
        direction="horizontal"
        autoSaveId={`phalanx-workbench-${projectId}`}
        className="workbench-scrollbar h-full min-h-0 w-full overflow-hidden rounded-xl border border-border/70 bg-background"
      >
        <Panel id="tree" order={1} defaultSize={22} minSize={15} maxSize={38} className="min-h-0 min-w-0 overflow-hidden">
          {left}
        </Panel>
        <ResizeHandle />
        <Panel id="create" order={2} defaultSize={50} minSize={32} className="min-h-0 min-w-0 overflow-hidden">
          {center}
        </Panel>
        <ResizeHandle />
        <Panel id="preview" order={3} defaultSize={28} minSize={20} maxSize={45} className="min-h-0 min-w-0 overflow-hidden">
          {right}
        </Panel>
      </PanelGroup>
    );
  }

  const tabs = [
    { id: "tree" as const, label: "版本与运行", icon: GitBranch },
    { id: "create" as const, label: "创作区", icon: Sparkles },
    { id: "preview" as const, label: "预览", icon: Eye },
  ];
  return (
    <div className="workbench-scrollbar flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border/70">
      <div className="flex shrink-0 gap-1 border-b border-border/70 bg-muted/30 p-2" role="group" aria-label="工作台面板">
        {tabs.map((tab) => (
          <Button
            key={tab.id}
            type="button"
            variant={activePanel === tab.id ? "secondary" : "ghost"}
            size="sm"
            className="flex-1"
            onClick={() => onPanelChange(tab.id)}
            aria-pressed={activePanel === tab.id}
          >
            <tab.icon />
            {tab.label}
          </Button>
        ))}
      </div>
      <div className="min-h-0 flex-1">
        <div className={cn("h-full min-h-0", activePanel !== "tree" && "hidden")}>{left}</div>
        <div className={cn("h-full min-h-0", activePanel !== "create" && "hidden")}>{center}</div>
        <div className={cn("h-full min-h-0", activePanel !== "preview" && "hidden")}>{right}</div>
      </div>
    </div>
  );
}
