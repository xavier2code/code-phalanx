/** 项目会话与 Run 的变更操作：从 ProjectDetail 抽出的 mutation 集合，保持原有缓存与 URL 行为。 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { ProjectConversation } from "@phalanx/shared";
import type { Run } from "@/lib/types";
import { apiFetch, errorMessage } from "@/lib/api";
import { requestNotifyPermission } from "@/lib/notify";
import type { CreateRunInput } from "@/components/workbench/composer";

export type ConversationUrlPatch = Partial<Record<"conversation" | "run" | "file" | "panel", string>>;
type ConversationResponse = { conversations: ProjectConversation[] };

interface Options {
  projectId: string;
  selectedConversation: ProjectConversation | null;
  conversationParam: string;
  expandedConversationId: string | null;
  setExpandedConversationId: (id: string | null) => void;
  updateUrl: (patch: ConversationUrlPatch) => void;
  invalidateWorkbench: () => void;
}

export function useConversationActions({
  projectId,
  selectedConversation,
  conversationParam,
  expandedConversationId,
  setExpandedConversationId,
  updateUrl,
  invalidateWorkbench,
}: Options) {
  const qc = useQueryClient();

  const createConversation = useMutation({
    mutationFn: () => apiFetch<{ conversation: ProjectConversation }>(`/api/projects/${projectId}/conversations`, { method: "POST", json: {} }),
    onSuccess: ({ conversation }) => {
      qc.setQueriesData<ConversationResponse>({ queryKey: ["conversations", projectId] }, (old) => ({
        conversations: [conversation, ...(old?.conversations ?? []).filter((item) => item.id !== conversation.id)],
      }));
      setExpandedConversationId(null);
      updateUrl({ conversation: conversation.id, run: "", file: "", panel: "create" });
      invalidateWorkbench();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const deriveConversation = useMutation({
    mutationFn: (conversationId: string) => apiFetch<{ conversation: ProjectConversation }>(`/api/conversations/${conversationId}/derive`, { method: "POST", json: {} }),
    onSuccess: ({ conversation }) => {
      qc.setQueriesData<ConversationResponse>({ queryKey: ["conversations", projectId] }, (old) => ({
        conversations: [conversation, ...(old?.conversations ?? []).filter((item) => item.id !== conversation.id)],
      }));
      setExpandedConversationId(conversation.id);
      updateUrl({ conversation: conversation.id, run: "", file: "", panel: "create" });
      requestAnimationFrame(() => document.getElementById(`conversation-${conversation.id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
      invalidateWorkbench();
      toast.success("已创建派生会话，请输入新任务");
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const renameConversation = useMutation({
    mutationFn: ({ conversationId, name }: { conversationId: string; name: string }) =>
      apiFetch<{ conversation: ProjectConversation }>(`/api/conversations/${conversationId}`, { method: "PATCH", json: { name } }),
    onSuccess: ({ conversation }) => {
      qc.setQueriesData<ConversationResponse>({ queryKey: ["conversations", projectId] }, (old) => ({
        conversations: (old?.conversations ?? []).map((item) => item.id === conversation.id ? { ...item, ...conversation, runs: item.runs } : item),
      }));
      invalidateWorkbench();
    },
  });

  const deleteConversation = useMutation({
    mutationFn: (conversationId: string) => apiFetch(`/api/conversations/${conversationId}`, { method: "DELETE" }),
    onSuccess: (_, conversationId) => {
      qc.setQueriesData<ConversationResponse>({ queryKey: ["conversations", projectId] }, (old) => ({
        conversations: (old?.conversations ?? []).filter((item) => item.id !== conversationId),
      }));
      if (expandedConversationId === conversationId) setExpandedConversationId(null);
      if (conversationParam === conversationId) updateUrl({ conversation: "", run: "", file: "" });
      invalidateWorkbench();
    },
  });

  const startRun = useMutation({
    mutationFn: (input: CreateRunInput) => {
      if (!selectedConversation) throw new Error("请先选择或新建会话");
      requestNotifyPermission();
      return apiFetch<{ run: Run }>(`/api/conversations/${selectedConversation.id}/runs`, { method: "POST", json: input });
    },
    onSuccess: ({ run }) => {
      qc.setQueriesData<ConversationResponse>({ queryKey: ["conversations", projectId] }, (old) => ({
        conversations: (old?.conversations ?? []).map((conversation) => conversation.id === run.conversationId
          ? { ...conversation, runs: [...conversation.runs, run] }
          : conversation),
      }));
      setExpandedConversationId(run.conversationId);
      updateUrl({ conversation: run.conversationId, run: run.id, file: "", panel: "create" });
      invalidateWorkbench();
    },
  });

  return { createConversation, deriveConversation, renameConversation, deleteConversation, startRun };
}
