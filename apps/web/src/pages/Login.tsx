import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Lock, LogIn, Mail } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { AuthShell } from "@/components/auth-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage, signInWithPassword } from "@/lib/api";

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
    <AuthShell title="登录 Code Phalanx" description="用邀请注册的邮箱和密码登录">
      <form onSubmit={onSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="email">邮箱</Label>
          <div className="relative">
            <Mail className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
            <Input
              id="email"
              type="email"
              required
              autoFocus
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="pl-8"
            />
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="password">密码</Label>
          <div className="relative">
            <Lock className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
            <Input
              id="password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="pl-8"
            />
          </div>
        </div>
        {login.isError && (
          <p role="alert" className="text-sm text-destructive">
            {errorMessage(login.error)}
          </p>
        )}
        <Button type="submit" className="w-full" disabled={login.isPending} rolling>
          {login.isPending ? <Loader2 className="animate-spin" /> : <LogIn />}
          {login.isPending ? "登录中…" : "登录"}
        </Button>
        <p className="text-center text-sm text-muted-foreground">
          有邀请链接？
          <Link to="/register" className="font-medium text-primary hover:underline">
            去注册
          </Link>
        </p>
      </form>
    </AuthShell>
  );
}
