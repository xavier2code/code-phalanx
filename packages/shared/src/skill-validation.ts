import { LIMITS } from "./runs";
import { SKILL_MANIFEST_FILENAME, normalizeSkillBundle, parseSkillManifest, type RawSkillEntry } from "./skills";
import { dlpScan } from "../../../runner/resources/extensions/dlp-rules";
import { HttpError } from "./errors";

const MB = 1024 * 1024;
const MAX_SKILL_KB = Math.round(LIMITS.maxSkillBytes / 1024);
const MAX_SKILL_FILE_KB = Math.round(LIMITS.maxSkillFileBytes / 1024);
const MAX_BUNDLE_MB = Math.round(LIMITS.maxSkillBundleBytes / MB);

export function skillTooLargeError(): HttpError {
  return new HttpError(413, "skill_too_large", `SKILL.md 不能超过 ${MAX_SKILL_KB}KB`);
}
export function bundleTooLargeError(): HttpError {
  return new HttpError(413, "skill_too_large", `技能包总大小不能超过 ${MAX_BUNDLE_MB}MB`);
}
export function fileTooLargeError(filePath?: string): HttpError {
  return new HttpError(413, "skill_file_too_large", filePath ? `单个附带文件不能超过 ${MAX_SKILL_FILE_KB}KB（${filePath}）` : `单个附带文件不能超过 ${MAX_SKILL_FILE_KB}KB`);
}
export function tooManyFilesError(): HttpError {
  return new HttpError(400, "too_many_skill_files", `每个技能最多 ${LIMITS.maxSkillFiles} 个文件（含 SKILL.md）`);
}

export function validateSkillContent(content: string, action: "上传" | "保存"): { name: string; description: string } {
  if (Buffer.byteLength(content, "utf8") > LIMITS.maxSkillBytes) throw skillTooLargeError();
  if (content.includes("\0")) throw new HttpError(400, "invalid_skill", "技能必须是 UTF-8 编码的文本内容");
  const parsed = parseSkillManifest(content);
  if (!parsed.ok) throw new HttpError(400, "invalid_skill", parsed.error);
  const hits = dlpScan(content, "high");
  if (hits.length > 0) {
    throw new HttpError(400, "skill_contains_secret", `技能内容中疑似包含密钥（${hits.map((h) => h.label).join("、")}），请移除后再${action}`);
  }
  return { name: parsed.name, description: parsed.description };
}

export interface ValidatedSkillUpload {
  name: string;
  description: string;
  manifestContent: string;
  files: Array<{ path: string; data: Buffer }>;
}

function decodeUtf8Text(data: Buffer): string | null {
  if (data.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return null;
  }
}

/** API 上传与 worker 仓库导入共用；本文件不得引入 Fastify 请求类型。 */
export function validateSkillUpload(entries: RawSkillEntry<Buffer>[]): ValidatedSkillUpload {
  const normalized = normalizeSkillBundle(entries);
  if (!normalized.ok) throw new HttpError(400, normalized.code, normalized.error);
  const files = normalized.files;
  if (files.length > LIMITS.maxSkillFiles) throw tooManyFilesError();

  let total = 0;
  for (const file of files) {
    total += file.data.length;
    if (total > LIMITS.maxSkillBundleBytes) throw bundleTooLargeError();
    if (file.path === SKILL_MANIFEST_FILENAME) {
      if (file.data.length === 0) throw new HttpError(400, "empty_file", "文件内容为空");
      if (file.data.length > LIMITS.maxSkillBytes) throw skillTooLargeError();
    } else {
      if (file.data.length === 0) throw new HttpError(400, "empty_file", `文件「${file.path}」内容为空`);
      if (file.data.length > LIMITS.maxSkillFileBytes) throw fileTooLargeError(file.path);
    }
  }

  const manifest = files.find((f) => f.path === SKILL_MANIFEST_FILENAME)!;
  if (manifest.data.includes(0)) throw new HttpError(400, "invalid_skill", "SKILL.md 必须是 UTF-8 编码的文本内容");
  const manifestContent = manifest.data.toString("utf8");
  const { name, description } = validateSkillContent(manifestContent, "上传");

  const extraFiles: Array<{ path: string; data: Buffer }> = [];
  for (const file of files) {
    if (file.path === SKILL_MANIFEST_FILENAME) continue;
    const text = decodeUtf8Text(file.data);
    if (text !== null) {
      const hits = dlpScan(text, "high");
      if (hits.length > 0) {
        throw new HttpError(400, "skill_contains_secret", `文件「${file.path}」中疑似包含密钥（${hits.map((h) => h.label).join("、")}），请移除后再上传`);
      }
    }
    extraFiles.push({ path: file.path, data: file.data });
  }
  return { name, description, manifestContent, files: extraFiles };
}
