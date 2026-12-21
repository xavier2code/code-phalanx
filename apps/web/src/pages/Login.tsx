import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { errorMessage, signInWithPassword } from "../lib/api";

export default function Login() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? "/";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const login = useMutation({
    mutationFn: () => signInWithPassword(email, password),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["session"] });
      navigate(from, { replace: true });
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate();
  };

  return (
    <div className="grid min-h-screen place-items-center px-4">
      <form onSubmit={onSubmit} className="w-full max-w-sm space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <div>
          <h1 className="text-xl font-semibold">登录 Code Phalanx</h1>
          <p className="mt-1 text-sm text-slate-500">用邀请注册的邮箱和密码登录</p>
        </div>
        <label className="block text-sm">
          <span className="text-slate-600">邮箱</span>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-500"
          />
        </label>
        <label className="block text-sm">
          <span className="text-slate-600">密码</span>
          <input
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-500"
          />
        </label>
        {login.isError && <p className="text-sm text-red-600">{errorMessage(login.error)}</p>}
        <button
          type="submit"
          disabled={login.isPending}
          className="w-full rounded-md bg-slate-900 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {login.isPending ? "登录中…" : "登录"}
        </button>
        <p className="text-center text-sm text-slate-500">
          有邀请链接？<Link to="/register" className="text-slate-900 underline">去注册</Link>
        </p>
      </form>
    </div>
  );
}
