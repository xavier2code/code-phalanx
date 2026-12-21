import { useQuery, useQueryClient } from "@tanstack/react-query";
import { NavLink, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { AuthContext } from "./lib/auth-context";
import { fetchSession, signOut } from "./lib/api";
import Admin from "./pages/Admin";
import Login from "./pages/Login";
import ProjectDetail from "./pages/ProjectDetail";
import Projects from "./pages/Projects";
import Register from "./pages/Register";
import Settings from "./pages/Settings";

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
    return <div className="grid min-h-screen place-items-center text-slate-500">加载中…</div>;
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

function Layout() {
  const { data } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const user = data?.user;

  const linkClass = ({ isActive }: { isActive: boolean }) =>
    `rounded-md px-3 py-1.5 text-sm ${isActive ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"}`;

  const handleSignOut = async () => {
    await signOut().catch(() => {});
    qc.clear();
    navigate("/login", { replace: true });
  };

  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-6 px-4">
          <span className="font-semibold tracking-tight">Code Phalanx</span>
          <nav className="flex items-center gap-1">
            <NavLink to="/" end className={linkClass}>
              项目
            </NavLink>
            <NavLink to="/settings" className={linkClass}>
              设置
            </NavLink>
            {user?.role === "admin" && (
              <NavLink to="/admin" className={linkClass}>
                管理
              </NavLink>
            )}
          </nav>
          <div className="ml-auto flex items-center gap-3 text-sm text-slate-500">
            <span>
              {user?.name}（{user?.email}）
            </span>
            <button onClick={handleSignOut} className="rounded-md px-2 py-1 hover:bg-slate-100">
              退出
            </button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-8">
        <Outlet />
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
        <Route path="/settings" element={<Settings />} />
        <Route path="/admin" element={<Admin />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
