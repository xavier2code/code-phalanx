import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { useEffect } from "react";
import {
  NavLink,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { ActiveRunsIndicator } from "@/components/active-runs";
import { AdminLayout } from "@/components/admin-layout";
import { BrandBadge } from "@/components/brand-mark";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { ThemeToggle } from "@/components/theme-toggle";
import { UserAvatar } from "@/components/user-avatar";
import { Button } from "@/components/ui/button";
import { fetchSession, signOut } from "@/lib/api";
import { AuthContext } from "@/lib/auth-context";
import Admin from "@/pages/Admin";
import AdminSettings from "@/pages/AdminSettings";
import Login from "@/pages/Login";
import PlatformSkills from "@/pages/PlatformSkills";
import ProjectDetail from "@/pages/ProjectDetail";
import Projects from "@/pages/Projects";
import Register from "@/pages/Register";
import Settings from "@/pages/Settings";

function useSession() {
  return useQuery({
    queryKey: ["session"],
    queryFn: fetchSession,
    staleTime: 60_000,
  });
}

function RequireAuth() {
  const { data, isLoading } = useSession();
  const location = useLocation();
  if (isLoading) {
    return (
      <div className="grid min-h-svh place-items-center text-sm text-muted-foreground">
        加载中…
      </div>
    );
  }
  if (!data) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  return (
    <AuthContext.Provider value={{ user: data.user }}>
      <Layout />
    </AuthContext.Provider>
  );
}

function RequireAdmin() {
  const { data, isLoading } = useSession();
  if (isLoading) {
    return (
      <div className="grid min-h-svh place-items-center text-sm text-muted-foreground">
        加载中…
      </div>
    );
  }
  // 菜单隐藏只是第一层；手动输入 /admin 时，普通用户也不进入管理页
  if (data?.user.role !== "admin") return <Navigate to="/" replace />;
  return <Outlet />;
}

function AccountRedirect() {
  const location = useLocation();
  return <Navigate to={{ pathname: "/account", search: location.search }} replace />;
}

function Layout() {
  const { data } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const user = data?.user;

  const linkClass = ({ isActive }: { isActive: boolean }) =>
    `group relative inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors after:absolute after:inset-x-3 after:bottom-0.5 after:h-0.5 after:origin-center after:scale-x-0 after:rounded-full after:bg-primary after:transition-transform after:duration-300 after:ease-spring after:content-[''] ${
      isActive
        ? "bg-primary/10 text-primary after:scale-x-100"
        : "text-muted-foreground hover:bg-accent hover:text-accent-foreground hover:after:scale-x-50"
    }`;

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

  const handleSignOut = async () => {
    await signOut().catch(() => {});
    qc.clear();
    navigate("/login", { replace: true });
  };

  return (
    <div className="flex min-h-svh flex-col bg-background text-foreground">
      <header className="sticky top-0 z-40 border-b border-border/70 bg-background/85 backdrop-blur">
        <div className="mx-auto flex h-14 w-full max-w-7xl items-center gap-4 px-4 sm:gap-6">
          <NavLink
            to="/"
            className="flex shrink-0 items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <BrandBadge />
            <span className="hidden text-[15px] font-semibold tracking-tight sm:inline">
              Code Phalanx
            </span>
          </NavLink>
          <nav className="flex items-center gap-1">
            <NavLink to="/" end className={linkClass}>
              项目
            </NavLink>
            <NavLink to="/skills" className={linkClass}>
              技能
            </NavLink>
            {user?.role === "admin" && (
              <NavLink to="/admin" className={linkClass}>
                管理
              </NavLink>
            )}
          </nav>
          <div className="ml-auto flex min-w-0 items-center gap-1.5 sm:gap-2">
            <ActiveRunsIndicator />
            <NavLink
              to="/account"
              title="个人中心"
              className="flex min-w-0 items-center gap-2 rounded-md px-1 py-1 transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <UserAvatar name={user?.name ?? ""} image={user?.image} size="xs" />
              <span className="hidden min-w-0 text-right sm:block">
                <span className="block truncate text-xs leading-tight font-medium">
                  {user?.name}
                </span>
                <span className="block truncate text-[11px] leading-tight text-muted-foreground">
                  {user?.email}
                </span>
              </span>
            </NavLink>
            <ThemeToggle />
            <Button
              variant="ghost"
              size="sm"
              onClick={handleSignOut}
              aria-label="退出登录"
              className="text-muted-foreground hover:text-foreground"
            >
              <LogOut />
              <span className="hidden sm:inline">退出</span>
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8">
        <ErrorBoundary
          scope="page"
          resetKey={location.pathname}
          onReset={() => {
            void qc.resetQueries();
          }}
        >
          <div key={location.pathname} className="page-enter">
            <Outlet />
          </div>
        </ErrorBoundary>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route element={<RequireAuth />}>
        <Route path="/" element={<Projects />} />
        <Route path="/projects/:id" element={<ProjectDetail />} />
        <Route path="/account" element={<Settings />} />
        <Route path="/settings" element={<AccountRedirect />} />
        <Route path="/skills" element={<PlatformSkills />} />
        <Route element={<RequireAdmin />}>
          <Route element={<AdminLayout />}>
            <Route path="/admin" element={<Navigate to="/admin/members" replace />} />
            <Route path="/admin/members" element={<Admin section="team" />} />
            <Route path="/admin/monitoring" element={<Admin section="monitor" />} />
            <Route path="/admin/settings" element={<AdminSettings />} />
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
