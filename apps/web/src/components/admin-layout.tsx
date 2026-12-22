import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";

const ADMIN_PATHS = {
  members: "/admin/members",
  monitoring: "/admin/monitoring",
  settings: "/admin/settings",
} as const;

type AdminSection = keyof typeof ADMIN_PATHS;

/** 管理二级导航：团队管理、运行监控与平台参数各自独立，不占用顶部一级菜单。 */
export function AdminLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const section: AdminSection = location.pathname.startsWith(ADMIN_PATHS.monitoring)
    ? "monitoring"
    : location.pathname.startsWith(ADMIN_PATHS.settings)
      ? "settings"
      : "members";

  return (
    <div className="space-y-6">
      <SegmentedTabs
        ariaLabel="管理"
        value={section}
        onChange={(value) => navigate(ADMIN_PATHS[value as AdminSection])}
        items={[
          { value: "members", label: "成员与邀请" },
          { value: "monitoring", label: "监控" },
          { value: "settings", label: "平台设置" },
        ]}
      />
      <Outlet />
    </div>
  );
}
