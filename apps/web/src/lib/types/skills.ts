export interface ProjectSkillFile {
  /** 技能目录内的相对路径（不含根目录 SKILL.md） */
  path: string;
  sizeBytes: number;
}

export interface ProjectSkill {
  id: string;
  /** frontmatter 里的 name（唯一，也是 /workspace/skills/<name>/ 的目录名） */
  name: string;
  description: string;
  sourceUrl?: string | null;
  sourceCommit?: string | null;
  sourcePath?: string | null;
  sourceCliVersion?: string | null;
  /** 技能目录文件总数（含根目录 SKILL.md） */
  fileCount: number;
  uploadedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectSkillDetail extends ProjectSkill {
  /** SKILL.md 全文（仅单个技能详情接口返回；列表不回传正文） */
  content: string;
  /** 除 SKILL.md 外的附带文件清单（仅路径与大小，不含内容） */
  files: ProjectSkillFile[];
}

export interface SkillImportCandidate {
  name: string;
  description: string;
  path: string;
}

export interface SkillImportJob {
  id: string;
  kind: "discover" | "install";
  scope: "platform" | "project";
  projectId: string | null;
  sourceUrl: string;
  skillName: string | null;
  status: "queued" | "running" | "succeeded" | "failed";
  result?: {
    skills?: SkillImportCandidate[];
    skillId?: string;
    name?: string;
    description?: string;
    sourceCommit?: string | null;
  } | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}
