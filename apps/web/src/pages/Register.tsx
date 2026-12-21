import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Lock, Mail, Ticket, User, UserPlus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AuthShell } from "@/components/auth-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiFetch, errorMessage, signInWithPassword } from "@/lib/api";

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
    <AuthShell title="邀请注册" description="注册需要管理员发放的邀请链接">
      <form onSubmit={onSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="inviteCode">邀请码</Label>
          <div className="relative">
            <Ticket className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
            <Input
              id="inviteCode"
              required
              autoComplete="off"
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value)}
              placeholder="从邀请链接中自动填入"
              className="pl-8"
            />
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="name">姓名</Label>
          <div className="relative">
            <User className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
            <Input
              id="name"
              required
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="pl-8"
            />
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="email">邮箱</Label>
          <div className="relative">
            <Mail className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
            <Input
              id="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="pl-8"
            />
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="password">密码（至少 10 位）</Label>
          <div className="relative">
            <Lock className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
            <Input
              id="password"
              type="password"
              required
              minLength={10}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="pl-8"
            />
          </div>
        </div>
        {register.isError && (
          <p role="alert" className="text-sm text-destructive">
            {errorMessage(register.error)}
          </p>
        )}
        <Button type="submit" className="w-full" disabled={register.isPending} rolling>
          {register.isPending ? <Loader2 className="animate-spin" /> : <UserPlus />}
          {register.isPending ? "注册中…" : "注册并登录"}
        </Button>
        <p className="text-center text-sm text-muted-foreground">
          已有账号？
          <Link to="/login" className="font-medium text-primary hover:underline">
            去登录
          </Link>
        </p>
      </form>
    </AuthShell>
  );
}
