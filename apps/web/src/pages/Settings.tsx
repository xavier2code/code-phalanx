import { useState } from "react";
import { AccountSecurityPanel } from "@/components/account-security-panel";
import { CredentialsPanel } from "@/components/credentials-panel";
import { PageHeader } from "@/components/page-header";
import { PersonalMemoryPanel } from "@/components/personal-memory-panel";
import { ProfileSettingsPanel } from "@/components/profile-settings";
import { Button } from "@/components/ui/button";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { useUrlState } from "@/hooks/use-url-state";

/** 个人中心外壳：分区与「添加 Key」入口；各分区独立维护状态。 */
export default function Settings() {
  const [tabParam, setTabParam] = useUrlState("tab", "profile");
  const [createOpen, setCreateOpen] = useState(false);
  const tab = tabParam === "keys" || tabParam === "memory" || tabParam === "security" ? tabParam : "profile";

  return (
    <div className="space-y-6">
      <PageHeader
        title="个人中心"
        description={
          tab === "keys"
            ? "平台不提供公共模型 Key，请填写你自己的模型 API Key。Key 加密保存，只在生成任务运行时短暂解密使用。"
            : tab === "memory"
              ? "记录你在所有项目里希望 Agent 沿用的个人偏好。只属于你自己，默认关闭，仅由你手动维护。"
              : tab === "security"
                ? "修改登录密码并管理已登录的设备。修改密码后当前设备保持登录，可选择同时退出其他设备。"
                : "管理头像、昵称与个人简介，查看近一年的 Token 消耗与活跃情况。"
        }
        actions={tab === "keys" ? <Button size="sm" onClick={() => setCreateOpen(true)} rolling>添加 Key</Button> : undefined}
      />
      <SegmentedTabs
        ariaLabel="个人中心分区"
        value={tab}
        onChange={(value) => setTabParam(value === "profile" ? "" : value)}
        items={[
          { value: "profile", label: "个人资料" },
          { value: "keys", label: "模型与 Key" },
          { value: "memory", label: "个人记忆" },
          { value: "security", label: "账号与安全" },
        ]}
      />
      {tab === "profile" && <div className="tab-panel"><ProfileSettingsPanel /></div>}
      {tab === "keys" && <CredentialsPanel createOpen={createOpen} onCreateOpenChange={setCreateOpen} />}
      {tab === "memory" && <div className="tab-panel"><PersonalMemoryPanel /></div>}
      {tab === "security" && <div className="tab-panel"><AccountSecurityPanel /></div>}
    </div>
  );
}
