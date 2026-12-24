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
    `inline-flex items-center whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium transition-colors duration-200 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 ${
      isActive
        ? "bg-accent text-foreground shadow-(--shadow-inset)"
        : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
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
    <div className="app-shell flex min-h-svh flex-col text-foreground">
      <header className="sticky top-0 z-40 border-b border-border/60 bg-background/70 backdrop-blur-xl backdrop-saturate-150">
        <div className="mx-auto flex h-16 w-full max-w-7xl items-center gap-3 px-4 sm:gap-6 sm:px-6 lg:px-8">
          <NavLink
            to="/"
            className="flex shrink-0 items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <BrandBadge />
            <span className="hidden text-[15px] font-semibold tracking-tight sm:inline">
              Code Phalanx
            </span>
          </NavLink>
          <nav className="flex items-center gap-0.5 sm:gap-1">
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
          <div className="ml-auto flex min-w-0 items-center gap-1 sm:gap-2">
            <ActiveRunsIndicator />
            <NavLink
              to="/account"
              title="个人中心"
              className="flex min-w-0 items-center gap-2 rounded-full px-1.5 py-1 transition-colors hover:bg-accent/70 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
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
      <main
        className={location.pathname.startsWith("/projects/")
          ? "mx-auto h-[calc(100svh-4rem)] min-h-0 w-full max-w-none flex-none overflow-hidden px-4 py-4"
          : "mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 sm:py-10 lg:px-8 lg:py-12"
        }
      >
        <ErrorBoundary
          scope="page"
          resetKey={location.pathname}
          onReset={() => {
            void qc.resetQueries();
          }}
        >
          <div
            key={location.pathname}
            className={`page-enter${location.pathname.startsWith("/projects/") ? " h-full min-h-0 overflow-hidden" : ""}`}
          >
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
