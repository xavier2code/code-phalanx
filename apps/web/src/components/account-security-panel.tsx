import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { changePassword, errorMessage, revokeOtherSessions, signOut } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";

const MIN_PASSWORD = 10;
const MAX_PASSWORD = 128;

/** 账号与安全：修改密码、退出其他设备与退出登录。 */
export function AccountSecurityPanel() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [revokeOthersOnChange, setRevokeOthersOnChange] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);

  const clearError = () => {
    if (formError) setFormError(null);
  };

  const change = useMutation({
    mutationFn: (vars: {
      currentPassword: string;
      newPassword: string;
      revokeOtherSessions: boolean;
    }) =>
      changePassword(vars.currentPassword, vars.newPassword, vars.revokeOtherSessions),
    onSuccess: (_data, vars) => {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setFormError(null);
      toast.success(
        vars.revokeOtherSessions ? "密码已修改，其他设备已退出登录" : "密码已修改",
      );
    },
    onError: (err) => setFormError(errorMessage(err)),
  });

  const revokeOthers = useMutation({
    mutationFn: revokeOtherSessions,
    onSuccess: () => toast.success("已退出其他设备"),
    onError: (err) => toast.error(errorMessage(err)),
  });

  const logout = useMutation({
    mutationFn: async () => {
      await signOut().catch(() => {});
    },
    onSettled: () => {
      qc.clear();
      navigate("/login", { replace: true });
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (change.isPending) return;
    if (newPassword.length < MIN_PASSWORD) {
      setFormError(`新密码至少 ${MIN_PASSWORD} 位`);
      return;
    }
    if (newPassword === currentPassword) {
      setFormError("新密码不能与当前密码相同");
      return;
    }
    if (newPassword !== confirmPassword) {
      setFormError("两次输入的新密码不一致");
      return;
    }
    setFormError(null);
    change.mutate({
      currentPassword,
      newPassword,
      revokeOtherSessions: revokeOthersOnChange,
    });
  };

  const busy = revokeOthers.isPending || logout.isPending;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">修改密码</CardTitle>
          <CardDescription>
            新密码至少 {MIN_PASSWORD}{" "}
            位，与注册规则一致。修改后当前设备保持登录；勾选「同时退出其他设备」会让其他设备上的登录会话立即失效。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={onSubmit}>
            <div className="space-y-1.5">
              <Label htmlFor="current-password">当前密码</Label>
              <Input
                id="current-password"
                type="password"
                autoComplete="current-password"
                maxLength={MAX_PASSWORD}
                value={currentPassword}
                onChange={(e) => {
                  setCurrentPassword(e.target.value);
                  clearError();
                }}
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="new-password">新密码</Label>
                <Input
                  id="new-password"
                  type="password"
                  autoComplete="new-password"
                  maxLength={MAX_PASSWORD}
                  placeholder={`至少 ${MIN_PASSWORD} 位`}
                  value={newPassword}
                  onChange={(e) => {
                    setNewPassword(e.target.value);
                    clearError();
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="confirm-password">确认新密码</Label>
                <Input
                  id="confirm-password"
                  type="password"
                  autoComplete="new-password"
                  maxLength={MAX_PASSWORD}
                  placeholder="再次输入新密码"
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    clearError();
                  }}
                />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="revoke-other-sessions"
                checked={revokeOthersOnChange}
                onCheckedChange={(checked) => setRevokeOthersOnChange(checked === true)}
              />
              <Label
                htmlFor="revoke-other-sessions"
                className="cursor-pointer text-sm font-normal text-muted-foreground"
              >
                同时退出其他设备
              </Label>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="submit"
                size="sm"
                disabled={
                  change.isPending || !currentPassword || !newPassword || !confirmPassword
                }
                rolling
              >
                {change.isPending && <Loader2 className="animate-spin" />}
                {change.isPending ? "修改中…" : "修改密码"}
              </Button>
              {formError && (
                <p role="alert" className="text-sm text-destructive">
                  {formError}
                </p>
              )}
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">登录与设备</CardTitle>
          <CardDescription>
            退出其他设备后，其他设备上的登录会话立即失效；退出登录只退出当前设备。后台正在运行的生成任务不会中断。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 truncate text-sm text-muted-foreground">
              当前账号：{user.email}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => revokeOthers.mutate()}
              >
                {revokeOthers.isPending && <Loader2 className="animate-spin" />}
                {revokeOthers.isPending ? "退出中…" : "退出其他设备"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => logout.mutate()}
              >
                {logout.isPending && <Loader2 className="animate-spin" />}
                {logout.isPending ? "退出中…" : "退出登录"}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
