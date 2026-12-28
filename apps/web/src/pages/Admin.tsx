import { useEffect, useState } from "react";
import { AdminInvitesPanel } from "@/components/admin-invites-panel";
import { AdminMembersPanel } from "@/components/admin-members-panel";
import { AdminUsagePanel } from "@/components/admin-usage-panel";
import { ErrorState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { ServerResourcesPanel } from "@/components/server-resources";
import { Card } from "@/components/ui/card";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { useAuth } from "@/lib/auth-context";

type AdminSection = "team" | "monitor";
type AdminTab = "members" | "invites" | "usage" | "resources";

/** 管理页外壳：权限、页头与分区；具体业务在 admin-*-panel.tsx。 */
export default function Admin({ section = "team" }: { section?: AdminSection }) {
  const { user } = useAuth();
  const [tab, setTab] = useState<AdminTab>(section === "monitor" ? "usage" : "members");
  useEffect(() => {
    setTab(section === "monitor" ? "usage" : "members");
  }, [section]);

  if (user.role !== "admin") {
    return (
      <Card>
        <ErrorState title="需要管理员权限" message="当前账号不是管理员，无法访问此页面。" />
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={section === "team" ? "成员与邀请" : "监控"}
        description={section === "team"
          ? "管理谁可以使用平台：成员角色、账号状态与邀请记录。"
          : "查看全平台用量趋势和服务器 CPU、内存、磁盘与负载。"}
      />
      <SegmentedTabs
        ariaLabel={section === "team" ? "成员与邀请分区" : "监控分区"}
        value={tab}
        onChange={setTab}
        items={section === "team" ? [
          { value: "members", label: "成员" },
          { value: "invites", label: "邀请记录" },
        ] : [
          { value: "usage", label: "用量统计" },
          { value: "resources", label: "服务器资源" },
        ]}
      />
      {tab === "invites" && <AdminInvitesPanel />}
      {tab === "members" && <AdminMembersPanel currentUserId={user.id} />}
      {tab === "usage" && <AdminUsagePanel />}
      {tab === "resources" && <div className="tab-panel"><ServerResourcesPanel /></div>}
    </div>
  );
}
