/** 个人中心 → 模型与 Key：提示词优化开关（按人）。开启后创作区出现「优化提示词」按钮。 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { apiFetch, errorMessage } from "@/lib/api";

export function PromptOptimizeCard() {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["prompt-optimize"],
    queryFn: () => apiFetch<{ enabled: boolean; dailyLimit: number }>("/api/settings/prompt-optimize"),
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => apiFetch("/api/settings/prompt-optimize", { method: "PATCH", json: { enabled } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["prompt-optimize"] });
      toast.success("提示词优化设置已更新");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const enabled = query.data?.enabled ?? false;
  const dailyLimit = query.data?.dailyLimit ?? 20;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">提示词优化</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex items-start gap-2">
          <Checkbox
            id="prompt-optimize-enabled"
            checked={enabled}
            disabled={toggle.isPending}
            onCheckedChange={(v) => toggle.mutate(v === true)}
            className="mt-0.5"
          />
          <div className="space-y-0.5">
            <Label htmlFor="prompt-optimize-enabled" className="font-medium">启用提示词优化</Label>
            <p className="text-xs text-muted-foreground">
              {enabled
                ? `已开启。创作区会出现「优化提示词」按钮，点击后由你的默认模型把提示词改写得更清晰。每人每日 ${dailyLimit} 次，使用你自己的 Key，会产生费用。`
                : "默认关闭。开启后，创作区可以一键优化提示词，使用你自己的默认模型 Key，会产生费用。"}
            </p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
