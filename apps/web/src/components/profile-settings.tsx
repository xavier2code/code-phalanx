import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/empty-state";
import { UsageHeatmap } from "@/components/usage-heatmap";
import { UserAvatar } from "@/components/user-avatar";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { TextSwap } from "@/components/ui/text-swap";
import { WeatherCityField } from "@/components/weather-city-field";
import { apiFetch, apiUpload, errorMessage } from "@/lib/api";
import type { UserProfile, UserProfilePayload } from "@/lib/types";

const AVATAR_MAX_BYTES = 1024 * 1024;
const AVATAR_TYPES = ["image/png", "image/jpeg", "image/webp"];
const BIO_MAX = 200;

const fmtNum = (n: number) => n.toLocaleString("en-US");
const fmtUsd = (n: number) => `$${n.toFixed(4)}`;

/** 个人资料（头像 / 昵称 / 简介）与活跃用量；放在「个人中心」的个人资料分区。 */
export function ProfileSettingsPanel() {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["profile"],
    queryFn: () => apiFetch<UserProfilePayload>("/api/settings/profile"),
  });
  const profile = query.data?.profile;
  const stats = query.data?.stats;

  const [draft, setDraft] = useState<{ name: string; bio: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const nameValue = draft === null ? (profile?.name ?? "") : draft.name;
  const bioValue = draft === null ? (profile?.bio ?? "") : draft.bio;
  const dirty =
    !!profile && (nameValue.trim() !== profile.name || bioValue.trim() !== profile.bio);

  const patchCachedProfile = (patch: Partial<UserProfile>) => {
    qc.setQueryData<UserProfilePayload>(["profile"], (old) =>
      old ? { ...old, profile: { ...old.profile, ...patch } } : old,
    );
  };

  const save = useMutation({
    mutationFn: () =>
      apiFetch<{ profile: UserProfile }>("/api/settings/profile", {
        method: "PATCH",
        json: { name: nameValue.trim(), bio: bioValue.trim() },
      }),
    onSuccess: ({ profile: updated }) => {
      qc.setQueryData<UserProfilePayload>(["profile"], (old) =>
        old ? { ...old, profile: updated } : old,
      );
      setDraft(null);
      void qc.invalidateQueries({ queryKey: ["session"] });
      toast.success("个人资料已保存");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const uploadAvatar = useMutation({
    mutationFn: (file: File) => apiUpload<{ image: string }>("/api/settings/avatar", file),
    onSuccess: ({ image }) => {
      patchCachedProfile({ image });
      void qc.invalidateQueries({ queryKey: ["session"] });
      toast.success("头像已更新");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const removeAvatar = useMutation({
    mutationFn: () => apiFetch<{ image: null }>("/api/settings/avatar", { method: "DELETE" }),
    onSuccess: () => {
      patchCachedProfile({ image: null });
      void qc.invalidateQueries({ queryKey: ["session"] });
      toast.success("头像已移除");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const onPickFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // 清空 value，允许再次选择同一张图片
    e.target.value = "";
    if (!file) return;
    if (file.size > AVATAR_MAX_BYTES) {
      toast.error("头像图片不能超过 1MB");
      return;
    }
    if (file.type && !AVATAR_TYPES.includes(file.type)) {
      toast.error("仅支持 PNG、JPEG、WebP 格式的图片");
      return;
    }
    uploadAvatar.mutate(file);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!dirty || save.isPending || !nameValue.trim()) return;
    save.mutate();
  };

  if (query.isLoading) {
    return (
      <div className="space-y-6">
        <Card>
          <CardHeader>
            <Skeleton className="h-5 w-24" />
            <Skeleton className="h-3.5 w-72 max-w-full" />
          </CardHeader>
          <CardContent className="flex flex-col gap-6 sm:flex-row">
            <Skeleton className="size-24 shrink-0 rounded-full" />
            <div className="flex-1 space-y-4">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-20 w-full" />
            </div>
          </CardContent>
        </Card>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-24 rounded-xl" />
          ))}
        </div>
        <Card>
          <CardHeader>
            <Skeleton className="h-5 w-28" />
            <Skeleton className="h-3.5 w-64 max-w-full" />
          </CardHeader>
          <CardContent>
            <Skeleton className="h-[123px] w-full max-w-[276px] rounded-lg sm:h-[164px] sm:max-w-[360px]" />
          </CardContent>
        </Card>
      </div>
    );
  }

  if (query.isError || !profile || !stats) {
    return (
      <Card>
        <ErrorState
          className="py-8"
          message={query.isError ? errorMessage(query.error) : "个人资料加载失败"}
          onRetry={() => void query.refetch()}
        />
      </Card>
    );
  }

  const { year, daily, dailyPeak, streak, totalActiveDays, range } = stats;
  const streakHint = !streak.lastActiveDate
    ? "还没有活跃记录"
    : streak.todayActive
      ? "今天已活跃，继续保持"
      : streak.current > 0
        ? "今天尚未活跃，今日活跃即可延续"
        : "今天尚未活跃，开始生成即可重新累计";

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">个人资料</CardTitle>
          <CardDescription>头像与昵称会显示在顶栏和项目成员列表里，个人简介仅自己可见。</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-6 sm:flex-row sm:items-start">
            <div className="flex shrink-0 flex-col items-center gap-2.5 sm:w-32">
              <UserAvatar name={nameValue} image={profile.image} size="xl" />
              <input
                ref={fileRef}
                type="file"
                accept={AVATAR_TYPES.join(",")}
                className="hidden"
                onChange={onPickFile}
              />
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={uploadAvatar.isPending || removeAvatar.isPending}
                  onClick={() => fileRef.current?.click()}
                >
                  {uploadAvatar.isPending && <Loader2 className="animate-spin" />}
                  {uploadAvatar.isPending ? "上传中…" : "更换头像"}
                </Button>
                {profile.image && (
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={removeAvatar.isPending || uploadAvatar.isPending}
                        className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      >
                        移除
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>移除头像</AlertDialogTitle>
                        <AlertDialogDescription>
                          移除后将回退为昵称首字头像，之后可以随时重新上传。
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction variant="destructive" onClick={() => removeAvatar.mutate()}>
                          移除
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                )}
              </div>
              <p className="text-center text-xs leading-tight text-muted-foreground">
                PNG / JPEG / WebP
                <br />
                不超过 1MB
              </p>
            </div>

            <form className="min-w-0 flex-1 space-y-4" onSubmit={onSubmit}>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="profile-name">昵称</Label>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {nameValue.length}/40
                  </span>
                </div>
                <Input
                  id="profile-name"
                  value={nameValue}
                  maxLength={40}
                  onChange={(e) => setDraft({ name: e.target.value, bio: bioValue })}
                  placeholder="显示名称"
                  autoComplete="nickname"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="profile-email">邮箱</Label>
                <Input id="profile-email" value={profile.email} disabled readOnly />
                <p className="text-xs text-muted-foreground">邮箱是登录账号，暂不支持修改。</p>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="profile-bio">个人简介</Label>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {bioValue.length}/{BIO_MAX}
                  </span>
                </div>
                <Textarea
                  id="profile-bio"
                  value={bioValue}
                  maxLength={BIO_MAX}
                  rows={3}
                  onChange={(e) => setDraft({ name: nameValue, bio: e.target.value })}
                  placeholder="一句话介绍自己，例如：负责会员运营方案策划"
                />
              </div>
              <WeatherCityField city={profile.weatherCity} />
              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit" size="sm" disabled={!dirty || save.isPending || !nameValue.trim()} rolling>
                  {save.isPending && <Loader2 className="animate-spin" />}
                  {save.isPending ? "保存中…" : "保存资料"}
                </Button>
                {dirty && !save.isPending && (
                  <span className="text-xs text-muted-foreground">有未保存的修改</span>
                )}
              </div>
            </form>
          </div>
        </CardContent>
      </Card>

      <section className="space-y-3">
        <div>
          <h2 className="text-base font-semibold">活跃与用量</h2>
          <p className="text-xs text-muted-foreground">
            按北京时间统计（近一年 {range.from} 至 {range.to}）；活跃指当天有生成运行或会话操作，Token 含输入、输出与缓存。
          </p>
        </div>
        <div className="stagger-list grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Card className="gap-0 py-4">
            <CardContent>
              <p className="text-xs text-muted-foreground">近一年 Token 消耗</p>
              <p className="mt-1 text-2xl font-semibold break-all tabular-nums">
                <TextSwap stateKey={year.totalTokens}>{fmtNum(year.totalTokens)}</TextSwap>
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                生成与会话整理合计，估算费用 {fmtUsd(year.costUsd)}
              </p>
            </CardContent>
          </Card>
          <Card className="gap-0 py-4">
            <CardContent>
              <p className="text-xs text-muted-foreground">日峰值</p>
              <p className="mt-1 text-2xl font-semibold break-all tabular-nums">
                <TextSwap stateKey={dailyPeak?.tokens ?? 0}>{dailyPeak ? fmtNum(dailyPeak.tokens) : "—"}</TextSwap>
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {dailyPeak ? `${dailyPeak.date} 单日最高` : "近一年暂无 Token 消耗"}
              </p>
            </CardContent>
          </Card>
          <Card className="gap-0 py-4">
            <CardContent>
              <p className="text-xs text-muted-foreground">连续活跃</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">
                <TextSwap stateKey={streak.current}>
                  {streak.current}
                  <span className="ml-1 text-base font-medium text-muted-foreground">天</span>
                </TextSwap>
              </p>
              <p className="mt-1 text-xs text-muted-foreground">{streakHint}</p>
            </CardContent>
          </Card>
          <Card className="gap-0 py-4">
            <CardContent>
              <p className="text-xs text-muted-foreground">累计活跃</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">
                <TextSwap stateKey={totalActiveDays}>
                  {totalActiveDays}
                  <span className="ml-1 text-base font-medium text-muted-foreground">天</span>
                </TextSwap>
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {streak.lastActiveDate ? `最近活跃 ${streak.lastActiveDate}` : "还没有活跃记录"}
              </p>
            </CardContent>
          </Card>
        </div>
        <p className="text-xs text-muted-foreground">
          近一年 Token 构成：输入 {fmtNum(year.inputTokens)} · 输出 {fmtNum(year.outputTokens)} ·
          缓存读 {fmtNum(year.cacheReadTokens)} · 缓存写 {fmtNum(year.cacheWriteTokens)}
        </p>
        <UsageHeatmap daily={daily} from={range.from} to={range.to} />
      </section>
    </div>
  );
}
