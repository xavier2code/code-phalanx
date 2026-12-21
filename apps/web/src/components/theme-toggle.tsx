import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";

import { Button } from "@/components/ui/button";
import { runThemeTransition } from "@/lib/theme-transition";

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="切换主题"
      title={isDark ? "切换到浅色模式" : "切换到深色模式"}
      onClick={() =>
        runThemeTransition(() => setTheme(isDark ? "light" : "dark"))
      }
    >
      {isDark ? <Sun /> : <Moon />}
    </Button>
  );
}
