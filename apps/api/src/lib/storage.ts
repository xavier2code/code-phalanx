import path from "node:path";
import { env } from "../env";

export const dataDir = env.DATA_DIR;
export const storageRoot = path.join(dataDir, "storage");
export const uploadsRoot = path.join(storageRoot, "uploads");
export const materialsMdRoot = path.join(storageRoot, "materials");
export const versionsRoot = path.join(storageRoot, "versions");
export const previewsRoot = path.join(dataDir, "previews");
export const workspacesRoot = path.join(dataDir, "workspaces");

export function uploadRelKey(projectId: string, materialId: string, ext: string): string {
  return `uploads/${projectId}/${materialId}/original.${ext}`;
}

export function materialMdRelKey(projectId: string, materialId: string): string {
  return `materials/${projectId}/${materialId}.md`;
}

export function absStoragePath(relKey: string): string {
  return path.join(storageRoot, relKey);
}

/** 新工作台文件键相对 DATA_DIR；即使 DB 被污染也不能越出数据目录。 */
export function absDataPath(relKey: string): string {
  if (!relKey || relKey.includes("\0") || path.isAbsolute(relKey)) {
    throw new Error("无效的文件存储键");
  }
  const root = path.resolve(dataDir);
  const target = path.resolve(root, relKey);
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw new Error("文件存储键越出数据目录");
  }
  return target;
}
