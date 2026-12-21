import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useAuth } from "../lib/auth-context";
import { apiFetch, errorMessage } from "../lib/api";
import type { AdminUsage, AdminUser, Invite } from "../lib/types";

const fmtNum = (n: number) => n.toLocaleString("en-US");
const fmtUsd = (n: number) => `$${n.toFixed(4)}`;
const fmtRate = (r: number | null) => (r == null ? "—" : `${(r * 100).toFixed(1)}%`);
const fmtDuration = (ms: number | null) => {
  if (ms == null) return "—";
  return ms >= 60000 ? `${(ms / 60000).toFixed(1)} 分钟` : `${(ms / 1000).toFixed(1)} 秒`;
};

function inviteState(invite: Invite): { text: string; className: string } {
  if (invite.usedAt) return { text: "已使用", className: "text-slate-400" };
  if (invite.revokedAt) return { text: "已撤销", className: "text-red-500" };
  if (new Date(invite.expiresAt) <= new Date()) return { text: "已过期", className: "text-amber-600" };
  return { text: "有效", className: "text-emerald-600" };
}

export default function Admin() {
  const { user } = useAuth();
  const qc = useQueryClient();

  const invites = useQuery({
    queryKey: ["admin-invites"],
    queryFn: () => apiFetch<{ invites: Invite[] }>("/api/admin/invites"),
  });
  const users = useQuery({
    queryKey: ["admin-users"],
    queryFn: () => apiFetch<{ users: AdminUser[] }>("/api/admin/users"),
  });

  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [expiresInDays, setExpiresInDays] = useState(7);
  const [lastUrl, setLastUrl] = useState<string | null>(null);
  const [usageDays, setUsageDays] = useState(30);

  const usage = useQuery({
    queryKey: ["admin-usage", usageDays],
    queryFn: () => apiFetch<AdminUsage>(`/api/admin/usage?days=${usageDays}`),
    enabled: user.role === "admin",
  });

  const refresh = () => void qc.invalidateQueries({ queryKey: ["admin-invites"] });

  const create = useMutation({
    mutationFn: () =>
      apiFetch<{ invite: Invite; registerUrl: string }>("/api/admin/invites", {
        method: "POST",
        json: {
          email: email.trim() || undefined,
          note: note.trim() || undefined,
          expiresInDays,
        },
      }),
    onSuccess: (res) => {
      setLastUrl(res.registerUrl);
      setEmail("");
      setNote("");
      refresh();
    },
  });

  const revoke = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/admin/invites/${id}/revoke`, { method: "POST", json: {} }),
    onSuccess: refresh,
  });

  const updateUser = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: { role?: "member" | "admin"; status?: "active" | "disabled" } }) =>
      apiFetch<{ user: AdminUser }>(`/api/admin/users/${id}`, { method: "PATCH", json: patch }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["admin-users"] }),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  if (user.role !== "admin") {
    return <p className="text-sm text-red-600">需要管理员权限</p>;
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">管理</h1>
        <p className="mt-1 text-sm text-slate-500">发放邀请链接、管理成员、查看用量统计</p>
      </div>

      <section className="space-y-3">
        <h2 className="font-medium">创建邀请</h2>
        <form onSubmit={onSubmit} className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm sm:grid-cols-[1.2fr_1.2fr_auto_auto]">
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="限定邮箱（可选）"
            className="rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-500"
          />
          <input
            value={note}
            maxLength={120}
            onChange={(e) => setNote(e.target.value)}
            placeholder="备注（可选），例如：销售部小王"
            className="rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-500"
          />
          <select
            value={expiresInDays}
            onChange={(e) => setExpiresInDays(Number(e.target.value))}
            className="rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-500"
          >
            {[1, 3, 7, 14, 30].map((d) => (
              <option key={d} value={d}>
                {d} 天内有效
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={create.isPending}
            className="rounded-md bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {create.isPending ? "生成中…" : "生成邀请链接"}
          </button>
          {create.isError && <p className="text-red-600 sm:col-span-4">{errorMessage(create.error)}</p>}
        </form>
        {lastUrl && (
          <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm">
            <span className="shrink-0 text-emerald-700">新邀请链接：</span>
            <code className="min-w-0 flex-1 truncate">{lastUrl}</code>
            <button
              onClick={() => void navigator.clipboard.writeText(lastUrl)}
              className="shrink-0 rounded border border-emerald-300 px-2 py-1 text-emerald-700 hover:bg-emerald-100"
            >
              复制
            </button>
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="font-medium">邀请记录</h2>
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white p-4 text-sm">
          <table className="w-full min-w-[640px] text-left">
            <thead className="text-xs text-slate-500">
              <tr>
                <th className="pb-2 font-normal">备注 / 邮箱</th>
                <th className="pb-2 font-normal">状态</th>
                <th className="pb-2 font-normal">过期时间</th>
                <th className="pb-2 font-normal">链接</th>
                <th className="pb-2 font-normal"></th>
              </tr>
            </thead>
            <tbody>
              {invites.data?.invites.map((inv) => {
                const st = inviteState(inv);
                const active = st.text === "有效";
                return (
                  <tr key={inv.id} className="border-t border-slate-100">
                    <td className="py-2">
                      <p>{inv.note || "—"}</p>
                      {inv.email && <p className="text-xs text-slate-400">{inv.email}</p>}
                    </td>
                    <td className={`py-2 text-xs ${st.className}`}>{st.text}</td>
                    <td className="py-2 text-xs text-slate-500">{new Date(inv.expiresAt).toLocaleString("zh-CN")}</td>
                    <td className="max-w-[220px] truncate py-2 text-xs text-slate-500">{inv.registerUrl}</td>
                    <td className="py-2 text-right">
                      {active && (
                        <button
                          onClick={() => revoke.mutate(inv.id)}
                          className="rounded border border-slate-300 px-2 py-1 text-xs text-red-600 hover:bg-red-50"
                        >
                          撤销
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="font-medium">成员</h2>
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white p-4 text-sm">
          <table className="w-full min-w-[480px] text-left">
            <thead className="text-xs text-slate-500">
              <tr>
                <th className="pb-2 font-normal">姓名</th>
                <th className="pb-2 font-normal">邮箱</th>
                <th className="pb-2 font-normal">角色</th>
                <th className="pb-2 font-normal">状态</th>
                <th className="pb-2 font-normal">注册时间</th>
                <th className="pb-2 text-right font-normal">操作</th>
              </tr>
            </thead>
            <tbody>
              {users.data?.users.map((u) => {
                const isSelf = u.id === user.id;
                return (
                  <tr key={u.id} className="border-t border-slate-100">
                    <td className="py-2">{u.name}</td>
                    <td className="py-2 text-slate-500">{u.email}</td>
                    <td className="py-2 text-xs">{u.role === "admin" ? "管理员" : "成员"}</td>
                    <td className="py-2 text-xs">{u.status === "active" ? "正常" : "已禁用"}</td>
                    <td className="py-2 text-xs text-slate-500">{new Date(u.createdAt).toLocaleString("zh-CN")}</td>
                    <td className="py-2">
                      <div className="flex justify-end gap-2 text-xs">
                        <button
                          disabled={isSelf || updateUser.isPending}
                          onClick={() =>
                            updateUser.mutate({
                              id: u.id,
                              patch: { role: u.role === "admin" ? "member" : "admin" },
                            })
                          }
                          className="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50 disabled:opacity-40"
                        >
                          {u.role === "admin" ? "设为成员" : "设为管理员"}
                        </button>
                        <button
                          disabled={isSelf || updateUser.isPending}
                          onClick={() =>
                            updateUser.mutate({
                              id: u.id,
                              patch: { status: u.status === "active" ? "disabled" : "active" },
                            })
                          }
                          className={`rounded border border-slate-300 px-2 py-1 disabled:opacity-40 ${
                            u.status === "active" ? "text-red-600 hover:bg-red-50" : "hover:bg-slate-50"
                          }`}
                        >
                          {u.status === "active" ? "禁用" : "启用"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {updateUser.isError && (
            <p className="mt-2 text-xs text-red-600">{errorMessage(updateUser.error)}</p>
          )}
          <p className="mt-3 text-xs text-slate-400">不能禁用自己的账号</p>
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-medium">用量统计</h2>
          <select
            value={usageDays}
            onChange={(e) => setUsageDays(Number(e.target.value))}
            className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs outline-none focus:border-slate-500"
          >
            {[7, 30, 90, 365].map((d) => (
              <option key={d} value={d}>
                近 {d} 天
              </option>
            ))}
          </select>
        </div>
        {usage.isLoading && <p className="text-sm text-slate-500">加载中…</p>}
        {usage.isError && <p className="text-sm text-red-600">{errorMessage(usage.error)}</p>}
        {usage.data && (() => {
          const { summary: s, byUser, byDay } = usage.data;
          const activeDays = byDay.filter((d) => d.runs > 0);
          const maxCost = Math.max(...activeDays.map((d) => d.costUsd), 0);
          const maxRuns = Math.max(...activeDays.map((d) => d.runs), 1);
          return (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
                  <p className="text-xs text-slate-500">运行次数</p>
                  <p className="mt-1 text-2xl font-semibold">{s.runs}</p>
                  <p className="mt-1 text-xs text-slate-400">
                    成功 {s.succeeded} · 失败 {s.failed} · 取消 {s.canceled} · 超时 {s.timedOut}
                    {s.active > 0 ? ` · 进行中 ${s.active}` : ""}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
                  <p className="text-xs text-slate-500">成功率（已结束运行）</p>
                  <p className="mt-1 text-2xl font-semibold">{fmtRate(s.successRate)}</p>
                  <p className="mt-1 text-xs text-slate-400">平均耗时 {fmtDuration(s.avgDurationMs)}</p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
                  <p className="text-xs text-slate-500">Token 总量</p>
                  <p className="mt-1 text-2xl font-semibold">{fmtNum(s.totalTokens)}</p>
                  <p className="mt-1 text-xs text-slate-400">
                    输入 {fmtNum(s.inputTokens)} · 输出 {fmtNum(s.outputTokens)} · 缓存读{" "}
                    {fmtNum(s.cacheReadTokens)} · 缓存写 {fmtNum(s.cacheWriteTokens)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
                  <p className="text-xs text-slate-500">估算费用（BYOK）</p>
                  <p className="mt-1 text-2xl font-semibold">{fmtUsd(s.costUsd)}</p>
                  <p className="mt-1 text-xs text-slate-400">按模型定价估算，实际以供应商账单为准</p>
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white p-4 text-sm">
                <h3 className="mb-2 text-xs font-medium text-slate-500">按成员</h3>
                {byUser.length === 0 ? (
                  <p className="text-sm text-slate-500">该时间段内暂无运行记录</p>
                ) : (
                  <table className="w-full min-w-[760px] text-left">
                    <thead className="text-xs text-slate-500">
                      <tr>
                        <th className="pb-2 font-normal">成员</th>
                        <th className="pb-2 text-right font-normal">运行</th>
                        <th className="pb-2 text-right font-normal">成功</th>
                        <th className="pb-2 text-right font-normal">失败</th>
                        <th className="pb-2 text-right font-normal">取消</th>
                        <th className="pb-2 text-right font-normal">成功率</th>
                        <th className="pb-2 text-right font-normal">输入 Token</th>
                        <th className="pb-2 text-right font-normal">输出 Token</th>
                        <th className="pb-2 text-right font-normal">费用</th>
                        <th className="pb-2 text-right font-normal">最近运行</th>
                      </tr>
                    </thead>
                    <tbody>
                      {byUser.map((u) => (
                        <tr key={u.userId} className="border-t border-slate-100">
                          <td className="py-2">
                            <p>{u.name || "—"}</p>
                            <p className="text-xs text-slate-400">{u.email}</p>
                          </td>
                          <td className="py-2 text-right">{u.runs}</td>
                          <td className="py-2 text-right">{u.succeeded}</td>
                          <td className="py-2 text-right">{u.failed}</td>
                          <td className="py-2 text-right">{u.canceled}</td>
                          <td className="py-2 text-right">{fmtRate(u.successRate)}</td>
                          <td className="py-2 text-right">{fmtNum(u.inputTokens)}</td>
                          <td className="py-2 text-right">{fmtNum(u.outputTokens)}</td>
                          <td className="py-2 text-right">{fmtUsd(u.costUsd)}</td>
                          <td className="py-2 text-right text-xs text-slate-500">
                            {u.lastRunAt ? new Date(u.lastRunAt).toLocaleString("zh-CN") : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
                <h3 className="mb-2 text-xs font-medium text-slate-500">
                  按日期（北京时间，仅有运行记录的日期）
                </h3>
                {activeDays.length === 0 ? (
                  <p className="text-sm text-slate-500">该时间段内暂无运行记录</p>
                ) : (
                  <ul className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                    {[...activeDays].reverse().map((d) => {
                      const width = maxCost > 0 ? (d.costUsd / maxCost) * 100 : (d.runs / maxRuns) * 100;
                      return (
                        <li key={d.date} className="grid grid-cols-[56px_1fr_auto] items-center gap-3 text-xs">
                          <span className="text-slate-500">{d.date.slice(5)}</span>
                          <span className="h-2 overflow-hidden rounded bg-slate-100">
                            <span
                              className="block h-full rounded bg-slate-800"
                              style={{ width: `${Math.max(width, 2)}%` }}
                            />
                          </span>
                          <span className="text-right text-slate-500">
                            {d.runs} 次 · {fmtUsd(d.costUsd)}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </>
          );
        })()}
      </section>
    </div>
  );
}
