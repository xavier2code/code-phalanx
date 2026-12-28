import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { normalizeWeatherHost } from "@phalanx/shared";
import { ErrorState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, errorMessage } from "@/lib/api";
import type { WeatherServiceState } from "@/lib/types";

interface Draft {
  apiHost: string;
  keyId: string;
  issuer: string;
  projectId: string;
}

/**
 * 平台级天气服务配置（和风天气）。默认关闭，关闭时顶栏天气整块不渲染。
 * 私钥只写不读：接口永不回传原文或密文，留空提交表示保持已保存的私钥不变。
 */
export function WeatherServiceCard() {
  const qc = useQueryClient();
  const [enabledDraft, setEnabledDraft] = useState<boolean | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [keyDraft, setKeyDraft] = useState("");
  const [replacingKey, setReplacingKey] = useState(false);

  const state = useQuery({
    queryKey: ["weather-service-admin"],
    queryFn: () => apiFetch<{ weather: WeatherServiceState }>("/api/admin/settings/weather"),
  });
  const data = state.data?.weather;

  useEffect(() => {
    if (data && draft === null) {
      setDraft({ apiHost: data.apiHost, keyId: data.keyId, issuer: data.issuer, projectId: data.projectId });
    }
  }, [data, draft]);

  const save = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      apiFetch<{ weather: WeatherServiceState }>("/api/admin/settings/weather", { method: "PATCH", json: payload }),
    onSuccess: () => {
      setEnabledDraft(null);
      setDraft(null);
      setKeyDraft("");
      setReplacingKey(false);
      void qc.invalidateQueries({ queryKey: ["weather-service-admin"] });
      void qc.invalidateQueries({ queryKey: ["weather-service"] });
      void qc.invalidateQueries({ queryKey: ["weather"] });
      toast.success("天气服务设置已保存");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const enabledNow = enabledDraft ?? data?.enabled ?? false;
  const fields = draft ?? { apiHost: "", keyId: "", issuer: "", projectId: "" };
  const hostInvalid = fields.apiHost.trim() !== "" && normalizeWeatherHost(fields.apiHost) === null;
  const enabledChanged = enabledDraft !== null && data !== undefined && enabledDraft !== data.enabled;
  const fieldsChanged =
    data !== undefined &&
    (["apiHost", "keyId", "issuer", "projectId"] as const).some((k) => fields[k].trim() !== data[k]);
  const keyChanged = keyDraft.trim() !== "";
  const canSave = data !== undefined && !hostInvalid && (enabledChanged || fieldsChanged || keyChanged);

  function submit() {
    if (!data || !canSave) return;
    const payload: Record<string, unknown> = {};
    if (enabledChanged) payload.enabled = enabledNow;
    for (const k of ["apiHost", "keyId", "issuer", "projectId"] as const) {
      if (fields[k].trim() !== data[k]) payload[k] = fields[k].trim();
    }
    if (keyChanged) payload.privateKey = keyDraft.trim();
    save.mutate(payload);
  }

  const showKeyInput = !data?.hasPrivateKey || replacingKey;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">天气服务</CardTitle>
        <CardDescription>
          接入和风天气，在顶栏显示成员所选城市的实时天气。默认关闭；开启并配置完成后，成员在个人中心选定城市即可看到。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {state.isLoading && <Skeleton className="h-40 w-full" />}
        {state.isError && <ErrorState message={errorMessage(state.error)} onRetry={() => void state.refetch()} />}
        {data && draft && (
          <>
            <div className="flex items-center gap-2">
              <Checkbox
                id="weather-enabled"
                checked={enabledNow}
                disabled={save.isPending}
                onCheckedChange={(v) => setEnabledDraft(v === true)}
              />
              <Label htmlFor="weather-enabled" className="font-medium">启用天气服务</Label>
              <span className="ml-auto text-xs text-muted-foreground">
                {data.ready ? "已就绪" : enabledNow ? "待配置完成" : "未启用"}
              </span>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="weather-host">API Host</Label>
                <Input
                  id="weather-host"
                  value={fields.apiHost}
                  disabled={!enabledNow || save.isPending}
                  onChange={(e) => setDraft({ ...fields, apiHost: e.target.value })}
                  placeholder="abcxyz.qweatherapi.com"
                  className="font-mono text-xs"
                />
                <p className="text-xs text-muted-foreground">填控制台给出的专属主机名，不要带协议、端口或路径。</p>
                {hostInvalid && <p role="alert" className="text-xs text-destructive">API Host 格式无效，只填主机名。</p>}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="weather-key-id">凭据 ID</Label>
                <Input
                  id="weather-key-id"
                  value={fields.keyId}
                  disabled={!enabledNow || save.isPending}
                  onChange={(e) => setDraft({ ...fields, keyId: e.target.value })}
                  placeholder="控制台凭据页面的 ID"
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="weather-issuer">开发者 ID</Label>
                <Input
                  id="weather-issuer"
                  value={fields.issuer}
                  disabled={!enabledNow || save.isPending}
                  onChange={(e) => setDraft({ ...fields, issuer: e.target.value })}
                  placeholder="Q 开头的 10 位开发者 ID"
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="weather-project-id">项目 ID</Label>
                <Input
                  id="weather-project-id"
                  value={fields.projectId}
                  disabled={!enabledNow || save.isPending}
                  onChange={(e) => setDraft({ ...fields, projectId: e.target.value })}
                  placeholder="控制台项目页面的 ID"
                  className="font-mono text-xs"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="weather-private-key">Ed25519 私钥</Label>
              {showKeyInput ? (
                <>
                  <Textarea
                    id="weather-private-key"
                    rows={4}
                    value={keyDraft}
                    disabled={!enabledNow || save.isPending}
                    onChange={(e) => setKeyDraft(e.target.value)}
                    placeholder={"-----BEGIN PRIVATE KEY-----\n…\n-----END PRIVATE KEY-----"}
                    className="font-mono text-xs"
                  />
                  <p className="text-xs text-muted-foreground">
                    {data.hasPrivateKey
                      ? "留空保存则保持已配置的私钥不变；粘贴新私钥并保存即更换。"
                      : "粘贴 openssl 生成的 PKCS8 PEM 私钥。私钥加密存储，任何接口都不会回传。"}
                  </p>
                  {data.hasPrivateKey && (
                    <Button type="button" variant="ghost" size="sm" disabled={save.isPending} onClick={() => { setReplacingKey(false); setKeyDraft(""); }}>
                      取消更换
                    </Button>
                  )}
                </>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">已配置私钥</span>
                  <Button type="button" variant="outline" size="sm" disabled={!enabledNow || save.isPending} onClick={() => setReplacingKey(true)}>
                    更换私钥
                  </Button>
                </div>
              )}
            </div>

            <Button type="button" disabled={!canSave || save.isPending} onClick={submit}>
              {save.isPending ? "保存中…" : "保存天气服务设置"}
            </Button>

            <section className="space-y-2 rounded-lg bg-muted/60 p-3 text-xs text-muted-foreground">
              <p>天气数据由平台统一调用和风接口，成员只需在个人中心选择城市。顶栏天气详情会按和风许可要求，同屏展示「和风天气」署名与接口返回的数据声明原文。</p>
              <p>配置步骤：在和风天气控制台创建项目与凭据 → 生成 Ed25519 密钥对并把公钥上传到控制台 → 将 API Host、凭据 ID、开发者 ID、项目 ID 与私钥填入上方。</p>
              <p className="font-mono">openssl genpkey -algorithm ED25519 -out ed25519-private.pem</p>
            </section>
          </>
        )}
      </CardContent>
    </Card>
  );
}