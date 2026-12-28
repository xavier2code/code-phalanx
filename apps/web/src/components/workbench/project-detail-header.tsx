import type { ProjectConversation } from "@phalanx/shared";
import {
  Archive,
  ArchiveRestore,
  Brain,
  LibraryBig,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Share2,
  Target,
  Users,
} from "lucide-react";
import { PageHeader } from "@/components/page-header";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { projectRoleMeta } from "@/lib/status";
import type { Project, ProjectAccessRole } from "@/lib/types";

export type ProjectDetailDialog = "session" | "share" | "members" | "skills" | "memory" | "goals" | "edit";

interface Props {
  project: Project;
  role: ProjectAccessRole;
  selectedConversation: ProjectConversation | null;
  sessionLabel: string;
  archiving: boolean;
  onOpen: (dialog: ProjectDetailDialog) => void;
  onArchiveChange: (archived: boolean) => void;
}

/** 项目详情页头部：项目元信息、弹窗入口与归档；不包含任何查询或弹窗状态。 */
export function ProjectDetailHeader({
  project: p,
  role,
  selectedConversation,
  sessionLabel,
  archiving,
  onOpen,
  onArchiveChange,
}: Props) {
  const archived = p.status === "archived";
  const canEdit = role === "owner" || role === "editor" || role === "admin";
  const canManage = role === "owner" || role === "admin";

  return (
    <PageHeader
      title={p.name}
      description={
        <span className="inline-flex flex-wrap items-center gap-2">
          {role !== "owner" && <Badge variant={projectRoleMeta(role).variant}>{projectRoleMeta(role).label}</Badge>}
          {archived && <Badge variant="outline">已归档</Badge>}
          {p.goal && <span>{p.goal}</span>}
        </span>
      }
      actions={
        <>
          <div className="hidden gap-2 xl:flex">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label={sessionLabel}
                  disabled={!selectedConversation}
                  onClick={() => onOpen("session")}
                >
                  <MessageSquare />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{selectedConversation ? sessionLabel : "请先选择会话"}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label="分享"
                  onClick={() => onOpen("share")}
                >
                  <Share2 />
                </Button>
              </TooltipTrigger>
              <TooltipContent>分享</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label="成员"
                  onClick={() => onOpen("members")}
                >
                  <Users />
                </Button>
              </TooltipTrigger>
              <TooltipContent>成员</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label="项目技能"
                  onClick={() => onOpen("skills")}
                >
                  <LibraryBig />
                </Button>
              </TooltipTrigger>
              <TooltipContent>项目技能</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label="项目记忆"
                  onClick={() => onOpen("memory")}
                >
                  <Brain />
                </Button>
              </TooltipTrigger>
              <TooltipContent>项目记忆</TooltipContent>
            </Tooltip>
            {canEdit && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    aria-label="目标"
                    onClick={() => onOpen("goals")}
                  >
                    <Target />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>目标</TooltipContent>
              </Tooltip>
            )}
          </div>
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="icon-sm" className="xl:hidden" aria-label="更多操作">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>更多操作</TooltipContent>
            </Tooltip>
            <DropdownMenuContent>
              <DropdownMenuItem disabled={!selectedConversation} onSelect={() => onOpen("session")}>
                会话
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onOpen("share")}>分享</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onOpen("members")}>成员</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onOpen("skills")}>项目技能</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onOpen("memory")}>项目记忆</DropdownMenuItem>
              {canEdit && <DropdownMenuItem onSelect={() => onOpen("goals")}>目标</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
          {canEdit && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button type="button" variant="outline" size="icon-sm" aria-label="编辑" onClick={() => onOpen("edit")}>
                  <Pencil />
                </Button>
              </TooltipTrigger>
              <TooltipContent>编辑</TooltipContent>
            </Tooltip>
          )}
          {canManage &&
            (archived ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    aria-label="恢复项目"
                    disabled={archiving}
                    onClick={() => onArchiveChange(false)}
                  >
                    <ArchiveRestore />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>恢复项目</TooltipContent>
              </Tooltip>
            ) : (
              <AlertDialog>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <AlertDialogTrigger asChild>
                      <Button type="button" variant="outline" size="icon-sm" aria-label="归档项目">
                        <Archive />
                      </Button>
                    </AlertDialogTrigger>
                  </TooltipTrigger>
                  <TooltipContent>归档项目</TooltipContent>
                </Tooltip>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>归档项目</AlertDialogTitle>
                    <AlertDialogDescription>
                      归档后所有成员都不能上传或生成；当前预览与源码下载仍保留。
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>取消</AlertDialogCancel>
                    <AlertDialogAction variant="destructive" onClick={() => onArchiveChange(true)}>
                      归档
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ))}
        </>
      }
    />
  );
}
