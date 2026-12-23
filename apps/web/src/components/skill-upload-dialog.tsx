import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SkillUploader } from "@/components/skill-uploader";

interface SkillUploadDialogProps {
  projectId: string;
  /** 缺省为项目技能；平台技能传 /api/platform/skills 与独立 queryKey */
  endpoint?: string;
  listQueryKey?: readonly unknown[];
  maxSkills?: number;
  scopeLabel?: string;
  onClose: () => void;
}

/** 技能上传弹窗：把 SkillUploader（点击 / 拖拽 / 文件夹 / 队列进度）装进 Dialog，
 *  由页面头部的「上传技能文件」图标按钮打开；关闭即卸载，队列状态随之清空。 */
export function SkillUploadDialog({
  projectId,
  endpoint,
  listQueryKey,
  maxSkills,
  scopeLabel = "项目",
  onClose,
}: SkillUploadDialogProps) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>上传{scopeLabel}技能</DialogTitle>
          <DialogDescription>
            只接受单个 SKILL.md（.md）或技能包（.zip），上传后从下一次生成开始生效。
          </DialogDescription>
        </DialogHeader>
        <SkillUploader
          projectId={projectId}
          endpoint={endpoint}
          listQueryKey={listQueryKey}
          maxSkills={maxSkills}
          scopeLabel={scopeLabel}
          flush
          allowFolder={false}
        />
      </DialogContent>
    </Dialog>
  );
}
