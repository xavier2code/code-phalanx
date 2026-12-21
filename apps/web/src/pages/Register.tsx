import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { apiFetch, errorMessage, signInWithPassword } from "../lib/api";

export default function Register() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [inviteCode, setInviteCode] = useState(params.get("invite") ?? "");

  const register = useMutation({
    mutationFn: async () => {
      await apiFetch("/api/register", {
        method: "POST",
        json: { name, email, password, inviteCode },
      });
      await signInWithPassword(email, password);
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["session"] });
      navigate("/", { replace: true });
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    register.mutate();
  };

  return (
    <div className="grid min-h-screen place-items-center px-4">
      <form onSubmit={onSubmit} className="w-full max-w-sm space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <div>
          <h1 className="text-xl font-semibold">邀请注册</h1>
          <p className="mt-1 text-sm text-slate-500">注册需要管理员发放的邀请链接</p>
        </div>
        <label className="block text-sm">
          <span className="text-slate-600">邀请码</span>
          <input
            required
            value={inviteCode}
            onChange={(e) => setInviteCode(e.target.value)}
            placeholder="从邀请链接中自动填入"
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-500"
          />
        </label>
        <label className="block text-sm">
          <span className="text-slate-600">姓名</span>
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-500"
          />
        </label>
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
          <span className="text-slate-600">密码（至少 10 位）</span>
          <input
            type="password"
            required
            minLength={10}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-500"
          />
        </label>
        {register.isError && <p className="text-sm text-red-600">{errorMessage(register.error)}</p>}
        <button
          type="submit"
          disabled={register.isPending}
          className="w-full rounded-md bg-slate-900 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {register.isPending ? "注册中…" : "注册并登录"}
        </button>
        <p className="text-center text-sm text-slate-500">
          已有账号？<Link to="/login" className="text-slate-900 underline">去登录</Link>
        </p>
      </form>
    </div>
  );
}
