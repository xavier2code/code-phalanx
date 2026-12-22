import path from "node:path";
import { env } from "./env";

export const dataDir = env.DATA_DIR;
export const storageDir = path.join(dataDir, "storage");
export const uploadsDir = path.join(storageDir, "uploads");
export const materialsMdDir = path.join(storageDir, "materials");
export const versionsDir = path.join(storageDir, "versions");
export const runsStorageDir = path.join(storageDir, "runs");
export const previewsDir = path.join(dataDir, "previews");
export const workspacesDir = path.join(dataDir, "workspaces");
export const skillImportsDir = path.join(dataDir, "skill-imports");
export const skillImportJobDir = (id: string) => path.join(skillImportsDir, id);

export const workspaceDir = (projectId: string) => path.join(workspacesDir, projectId);
export const siteDir = (projectId: string) => path.join(workspaceDir(projectId), "site");
export const artifactsDir = (projectId: string) => path.join(workspaceDir(projectId), "artifacts");
export const inputsDir = (projectId: string) => path.join(workspaceDir(projectId), "inputs");
export const skillsDir = (projectId: string) => path.join(workspaceDir(projectId), "skills");
export const platformSkillsDir = (projectId: string) => path.join(workspaceDir(projectId), "platform-skills");
export const sessionsDir = (projectId: string) => path.join(workspaceDir(projectId), ".pi-sessions");
export const runTmpDir = (projectId: string) => path.join(workspaceDir(projectId), ".pi-run");
export const agentDir = (projectId: string) => path.join(runTmpDir(projectId), "agent");
export const runStorageDir = (projectId: string, runId: string) => path.join(runsStorageDir, projectId, runId);
export const versionSourceSnapshotDir = (projectId: string, versionId: string) =>
  path.join(versionsDir, projectId, versionId, "source");
