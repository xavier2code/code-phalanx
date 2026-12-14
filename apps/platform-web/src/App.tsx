import {
  canTransitionRequirement,
  type RequirementStatus,
} from "@pi-platform/protocol";

const MODULES = [
  { key: "requirements", name: "需求与资产中心", desc: "草稿编辑、编号 AC、评审分享、确认进迭代冻结快照" },
  { key: "pm-workspace", name: "PM 云端 pi 工作区", desc: "零安装直连平台托管 pi 容器" },
  { key: "change-review", name: "Tech Lead 变更审批", desc: "结构化 Diff + AI 影响分析 + 批准/延后/打回" },
  { key: "iterations", name: "迭代与 Gitea 交付", desc: "任务派发、PR 状态、免登一键预览、里程碑部署" },
  { key: "analytics", name: "用量与效能统计", desc: "桌面端离线遥测聚合分析" },
  { key: "admin", name: "安全与审计中心", desc: "SSO / RBAC、Token 即时吊销、权威审计日志" },
];

const SAMPLE_FLOW: RequirementStatus[] = [
  "draft",
  "in_review",
  "approved",
  "in_iteration",
  "accepted",
];

export function App() {
  const validStart = canTransitionRequirement("draft", "in_review");
  return (
    <main style={{ maxWidth: 960, margin: "40px auto", padding: "0 20px", fontFamily: "system-ui, sans-serif" }}>
      <h1 style={{ marginBottom: 6 }}>AI 研发协同平台 · Web 门户</h1>
      <p style={{ color: "#6b7280", marginTop: 0 }}>
        React + Vite + TypeScript · 共享 <code>@pi-platform/protocol</code>（状态校验就绪：{String(validStart)}）
      </p>

      <section style={{ margin: "24px 0", padding: 16, borderRadius: 10, background: "#f8faff", border: "1px solid #d6defb" }}>
        <strong>需求主干流转：</strong>
        <span>{SAMPLE_FLOW.join(" → ")}</span>
      </section>

      <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 16 }}>
        {MODULES.map((m) => (
          <div key={m.key} style={{ padding: 16, borderRadius: 10, border: "1px solid #e5e7eb" }}>
            <h3 style={{ margin: "0 0 6px" }}>{m.name}</h3>
            <p style={{ margin: 0, fontSize: 13, color: "#4b5563" }}>{m.desc}</p>
          </div>
        ))}
      </section>
    </main>
  );
}
