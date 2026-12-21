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
