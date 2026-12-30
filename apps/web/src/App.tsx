import { useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect } from "react";
import { motion } from "motion/react";
import { ReducedMotionConfig, spring, useTempoTransition } from "@animate-ui/react/utils/motion";
import {
  NavLink,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { ActiveRunsIndicator } from "@/components/active-runs";
import { AdminLayout } from "@/components/admin-layout";
import { BrandBadge } from "@/components/brand-mark";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { ThemeToggle } from "@/components/theme-toggle";
import { UserAvatar } from "@/components/user-avatar";
import { WeatherIndicator } from "@/components/weather-indicator";
import { Loader2 } from "lucide-react";
import { fetchSession } from "@/lib/api";
import { AuthContext } from "@/lib/auth-context";
import Login from "@/pages/Login";
import Projects from "@/pages/Projects";
import Register from "@/pages/Register";

// 管理、个人中心、项目详情与技能页按需加载；登录与项目列表保持首屏直出
const Admin = lazy(() => import("@/pages/Admin"));
const AdminSettings = lazy(() => import("@/pages/AdminSettings"));
const PlatformSkills = lazy(() => import("@/pages/PlatformSkills"));
const ProjectDetail = lazy(() => import("@/pages/ProjectDetail"));
const Settings = lazy(() => import("@/pages/Settings"));

function RouteLoading() {
  return (
    <div className="grid min-h-[40vh] place-items-center text-sm text-muted-foreground">
      <span className="inline-flex items-center gap-2"><Loader2 className="size-4 animate-spin" />页面加载中…</span>
    </div>
  );
}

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
  const location = useLocation();
  const user = data?.user;
  const selection = useTempoTransition(spring.selection);

  const linkClass = ({ isActive }: { isActive: boolean }) =>
    `relative isolate inline-flex items-center whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors duration-200 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 ${
      isActive
        ? "text-foreground"
        : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
    }`;

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

  return (
    <div className="app-shell flex min-h-svh flex-col text-foreground">
      <header className="sticky top-0 z-40 border-b border-border/70 bg-background/70 backdrop-blur-xl backdrop-saturate-150">
        <div className="mx-auto flex h-16 w-full max-w-7xl items-center gap-3 px-4 sm:gap-6 sm:px-6 lg:px-8">
          <NavLink
            to="/"
            className="flex shrink-0 items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <BrandBadge />
            <span className="hidden text-base font-semibold tracking-tight sm:inline">
              Code Phalanx
            </span>
          </NavLink>
          <ReducedMotionConfig>
          <nav className="flex items-center gap-0.5 sm:gap-1">
            <NavLink to="/" end className={linkClass}>
              {({ isActive }) => (
                <>
                  {isActive && <motion.span aria-hidden="true" layoutId="top-nav-active" initial={false} transition={selection} className="absolute inset-0 rounded-md bg-accent shadow-(--shadow-inset)" />}
                  <span className="relative z-10">项目</span>
                </>
              )}
            </NavLink>
            <NavLink to="/skills" className={linkClass}>
              {({ isActive }) => (
                <>
                  {isActive && <motion.span aria-hidden="true" layoutId="top-nav-active" initial={false} transition={selection} className="absolute inset-0 rounded-md bg-accent shadow-(--shadow-inset)" />}
                  <span className="relative z-10">技能</span>
                </>
              )}
            </NavLink>
            {user?.role === "admin" && (
              <NavLink to="/admin" className={linkClass}>
                {({ isActive }) => (
                  <>
                    {isActive && <motion.span aria-hidden="true" layoutId="top-nav-active" initial={false} transition={selection} className="absolute inset-0 rounded-md bg-accent shadow-(--shadow-inset)" />}
                    <span className="relative z-10">管理</span>
                  </>
                )}
              </NavLink>
            )}
          </nav>
          </ReducedMotionConfig>
          <div className="ml-auto flex min-w-0 items-center gap-1 sm:gap-2">
            <ActiveRunsIndicator />
            <WeatherIndicator />
            <NavLink
              to="/account"
              title="个人中心"
              aria-label="个人中心"
              className="flex items-center rounded-md px-1.5 py-1 transition-colors hover:bg-accent/70 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <UserAvatar name={user?.name ?? ""} image={user?.image} size="xs" />
            </NavLink>
            <ThemeToggle />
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
            <Suspense fallback={<RouteLoading />}>
              <Outlet />
            </Suspense>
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
