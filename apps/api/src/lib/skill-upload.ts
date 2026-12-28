import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { LIMITS, SKILL_MANIFEST_FILENAME, type RawSkillEntry } from "@phalanx/shared";
import { HttpError } from "./errors";
import { extractSkillZipEntries } from "./skill-package";
import {
  bundleTooLargeError,
  skillTooLargeError,
  tooManyFilesError,
} from "@phalanx/shared/skill-validation";

export {
  bundleTooLargeError,
  fileTooLargeError,
  skillTooLargeError,
  tooManyFilesError,
  validateSkillContent,
  validateSkillUpload,
} from "@phalanx/shared/skill-validation";
export type { ValidatedSkillUpload } from "@phalanx/shared/skill-validation";

const MB = 1024 * 1024;
const MAX_SKILL_KB = Math.round(LIMITS.maxSkillBytes / 1024);
const MAX_BUNDLE_MB = Math.round(LIMITS.maxSkillBundleBytes / MB);

export function tooManySkillsError(message: string): HttpError {
  return new HttpError(409, "too_many_skills", message);
}
export function skillNameExistsError(name: string): HttpError {
  return new HttpError(409, "skill_name_exists", `已有同名技能「${name}」，请修改 frontmatter 里的 name`);
}

function isTooLarge(err: unknown): boolean {
  return (err as { code?: string })?.code === "FST_REQ_FILE_TOO_LARGE";
}
function cleanFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 上传文件名必须清理控制字符，不能放宽
  return base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
}

export const patchSkillBody = z.object({
  content: z.string().min(1).max(LIMITS.maxSkillBytes),
});

export type SkillUploadPayload =
  | { kind: "single"; filename: string; data: Buffer }
  | { kind: "bundle"; entries: RawSkillEntry<Buffer>[] };

const multipartLimits = {
  fileSize: LIMITS.maxSkillArchiveBytes,
  files: LIMITS.maxSkillFiles + 10,
  fields: 4,
  fieldSize: 64 * 1024,
  parts: LIMITS.maxSkillFiles + 20,
};

/** 读取技能上传 multipart：file 单个 .md/.zip，或 files + paths 上传文件夹。 */
export async function readSkillUpload(req: FastifyRequest): Promise<SkillUploadPayload> {
  let single: { filename: string; data: Buffer } | null = null;
  const bundleFiles: Array<{ filename: string; data: Buffer }> = [];
  let pathsRaw: string | null = null;
  let bundleBytes = 0;

  try {
    for await (const part of req.parts({ limits: multipartLimits })) {
      if (part.type === "field") {
        if (part.fieldname === "paths" && typeof part.value === "string") pathsRaw = part.value;
        else throw new HttpError(400, "invalid_request", "上传表单包含未知字段");
        continue;
      }
      if (part.fieldname === "file") {
        const data = await part.toBuffer();
        if (single) throw new HttpError(400, "invalid_request", "字段 file 只能上传一个文件");
        single = { filename: part.filename ?? "", data };
      } else if (part.fieldname === "files") {
        const data = await part.toBuffer();
        bundleBytes += data.length;
        if (bundleBytes > LIMITS.maxSkillBundleBytes) throw bundleTooLargeError();
        bundleFiles.push({ filename: part.filename ?? "", data });
      } else {
        part.file.resume();
        throw new HttpError(400, "invalid_request", "未知的文件字段名（应为 file 或 files）");
      }
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if (isTooLarge(err)) {
      throw new HttpError(413, "skill_too_large", `上传内容超过大小限制（SKILL.md 不能超过 ${MAX_SKILL_KB}KB，技能包不能超过 ${MAX_BUNDLE_MB}MB）`);
    }
    const code = (err as { code?: string })?.code;
    if (code === "FST_FILES_LIMIT" || code === "FST_PARTS_LIMIT") throw tooManyFilesError();
    if (code === "FST_FIELDS_LIMIT" || code === "FST_FIELD_SIZE_LIMIT" || code === "FST_FIELD_NAME_SIZE_LIMIT") {
      throw new HttpError(400, "invalid_request", "上传表单字段过多或过长");
    }
    throw err;
  }

  if (single && bundleFiles.length > 0) throw new HttpError(400, "invalid_request", "不要同时使用 file 与 files 字段");
  if (single) return { kind: "single", ...single };
  if (bundleFiles.length === 0) throw new HttpError(400, "file_required", "没有收到文件（字段名 file 或 files）");

  let paths: string[] | null = null;
  if (pathsRaw !== null) {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(pathsRaw);
    } catch {
      parsed = null;
    }
    if (!Array.isArray(parsed) || !parsed.every((p): p is string => typeof p === "string")) {
      throw new HttpError(400, "invalid_request", "paths 字段必须是相对路径字符串数组（JSON）");
    }
    paths = parsed;
    if (paths.length !== bundleFiles.length) throw new HttpError(400, "invalid_request", "paths 数量与上传文件数量不一致");
  }
  return {
    kind: "bundle",
    entries: bundleFiles.map((f, i) => ({ path: paths ? paths[i]! : f.filename, data: f.data })),
  };
}

export function entriesFromSingle(filename: string, data: Buffer): RawSkillEntry<Buffer>[] {
  const lower = cleanFilename(filename).toLowerCase();
  if (lower.endsWith(".md")) {
    if (data.length === 0) throw new HttpError(400, "empty_file", "文件内容为空");
    if (data.length > LIMITS.maxSkillBytes) throw skillTooLargeError();
    return [{ path: SKILL_MANIFEST_FILENAME, data }];
  }
  if (lower.endsWith(".zip")) {
    if (data.length === 0) throw new HttpError(400, "empty_file", "压缩包内容为空");
    return extractSkillZipEntries(data);
  }
  throw new HttpError(400, "unsupported_file_type", "技能只支持 .md（单个 SKILL.md）或 .zip（技能包）");
}
