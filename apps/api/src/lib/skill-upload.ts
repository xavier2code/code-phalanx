import type { FastifyRequest } from "fastify";
import { z } from "zod";
import {
  LIMITS,
  RESERVED_SKILL_NAMES,
  SKILL_MANIFEST_FILENAME,
  normalizeSkillBundle,
  parseSkillManifest,
  type RawSkillEntry,
} from "@phalanx/shared";
import { HttpError } from "./errors";
import { decodeUtf8Text, extractSkillZipEntries } from "./skill-package";
// DLP 规则的唯一来源（与守卫、材料转换同一份）
import { dlpScan } from "../../../../runner/resources/extensions/dlp-rules";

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

export function fileTooLargeError(path?: string): HttpError {
  return new HttpError(
    413,
    "skill_file_too_large",
    path
      ? `单个附带文件不能超过 ${MAX_SKILL_FILE_KB}KB（${path}）`
      : `单个附带文件不能超过 ${MAX_SKILL_FILE_KB}KB`,
  );
}

export function tooManyFilesError(): HttpError {
  return new HttpError(
    400,
    "too_many_skill_files",
    `每个技能最多 ${LIMITS.maxSkillFiles} 个文件（含 SKILL.md）`,
  );
}

export function tooManySkillsError(message: string): HttpError {
  return new HttpError(409, "too_many_skills", message);
}

export function skillNameExistsError(name: string): HttpError {
  return new HttpError(409, "skill_name_exists", `已有同名技能「${name}」，请修改 frontmatter 里的 name`);
}

function isTooLarge(err: unknown): boolean {
  return (err as { code?: string })?.code === "FST_REQ_FILE_TOO_LARGE";
}

// 去掉客户端可能带上的路径，只保留文件名本身
function cleanFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  return base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
}

export const patchSkillBody = z.object({
  content: z.string().min(1).max(LIMITS.maxSkillBytes),
});

// 上传与在线编辑共用同一套 SKILL.md 校验：大小、UTF-8、frontmatter、保留名与 DLP
export function validateSkillContent(content: string, action: "上传" | "保存"): { name: string; description: string } {
  if (Buffer.byteLength(content, "utf8") > LIMITS.maxSkillBytes) throw skillTooLargeError();
  if (content.includes("\0")) {
    throw new HttpError(400, "invalid_skill", "技能必须是 UTF-8 编码的文本内容");
  }
  const parsed = parseSkillManifest(content);
  if (!parsed.ok) {
    throw new HttpError(400, "invalid_skill", parsed.error);
  }
  if ((RESERVED_SKILL_NAMES as readonly string[]).includes(parsed.name)) {
    throw new HttpError(
      400,
      "skill_name_reserved",
      `名称「${parsed.name}」是平台内置技能的保留名，请修改 frontmatter 里的 name`,
    );
  }
  const hits = dlpScan(content, "high");
  if (hits.length > 0) {
    throw new HttpError(
      400,
      "skill_contains_secret",
      `技能内容中疑似包含密钥（${hits.map((h) => h.label).join("、")}），请移除后再${action}`,
    );
  }
  return { name: parsed.name, description: parsed.description };
}

export type SkillUploadPayload =
  | { kind: "single"; filename: string; data: Buffer }
  | { kind: "bundle"; entries: RawSkillEntry<Buffer>[] };

const multipartLimits = {
  // 单个 zip 的压缩包上限；SKILL.md 的 64KB 与附带文件的 2MB 在解包/读取后再校验
  fileSize: LIMITS.maxSkillArchiveBytes,
  // 多放几个余量给 .DS_Store 等会被忽略的垃圾文件，规范化后再卡精确的 maxSkillFiles
  files: LIMITS.maxSkillFiles + 10,
  fields: 4,
  fieldSize: 64 * 1024,
  parts: LIMITS.maxSkillFiles + 20,
};

/**
 * 读取技能上传的 multipart：
 * - `file` 单文件：.md（SKILL.md）或 .zip（技能包）
 * - `files` 多文件（+ `paths` JSON 数组，顺序对应）：浏览器选择文件夹时上传整目录
 */
export async function readSkillUpload(req: FastifyRequest): Promise<SkillUploadPayload> {
  let single: { filename: string; data: Buffer } | null = null;
  const bundleFiles: Array<{ filename: string; data: Buffer }> = [];
  let pathsRaw: string | null = null;
  let bundleBytes = 0;

  try {
    for await (const part of req.parts({ limits: multipartLimits })) {
      if (part.type === "field") {
        if (part.fieldname === "paths" && typeof part.value === "string") {
          pathsRaw = part.value;
        } else {
          throw new HttpError(400, "invalid_request", "上传表单包含未知字段");
        }
        continue;
      }
      if (part.fieldname === "file") {
        const data = await part.toBuffer();
        if (single) {
          throw new HttpError(400, "invalid_request", "字段 file 只能上传一个文件");
        }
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
      throw new HttpError(
        413,
        "skill_too_large",
        `上传内容超过大小限制（SKILL.md 不能超过 ${MAX_SKILL_KB}KB，技能包不能超过 ${MAX_BUNDLE_MB}MB）`,
      );
    }
    const code = (err as { code?: string })?.code;
    if (code === "FST_FILES_LIMIT" || code === "FST_PARTS_LIMIT") throw tooManyFilesError();
    if (code === "FST_FIELDS_LIMIT" || code === "FST_FIELD_SIZE_LIMIT" || code === "FST_FIELD_NAME_SIZE_LIMIT") {
      throw new HttpError(400, "invalid_request", "上传表单字段过多或过长");
    }
    throw err;
  }

  if (single && bundleFiles.length > 0) {
    throw new HttpError(400, "invalid_request", "不要同时使用 file 与 files 字段");
  }
  if (single) return { kind: "single", ...single };
  if (bundleFiles.length === 0) {
    throw new HttpError(400, "file_required", "没有收到文件（字段名 file 或 files）");
  }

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
    if (paths.length !== bundleFiles.length) {
      throw new HttpError(400, "invalid_request", "paths 数量与上传文件数量不一致");
    }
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
  throw new HttpError(
    400,
    "unsupported_file_type",
    "技能只支持 .md（单个 SKILL.md）或 .zip（技能包）",
  );
}

export interface ValidatedSkillUpload {
  name: string;
  description: string;
  manifestContent: string;
  /** 除 SKILL.md 外的附带文件，按路径排序 */
  files: Array<{ path: string; data: Buffer }>;
}

/** 统一校验技能包：路径与结构 → 数量与大小 → SKILL.md frontmatter/保留名/DLP → 文本附带文件 DLP */
export function validateSkillUpload(entries: RawSkillEntry<Buffer>[]): ValidatedSkillUpload {
  const normalized = normalizeSkillBundle(entries);
  if (!normalized.ok) {
    throw new HttpError(400, normalized.code, normalized.error);
  }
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
      if (file.data.length === 0) {
        throw new HttpError(400, "empty_file", `文件「${file.path}」内容为空`);
      }
      if (file.data.length > LIMITS.maxSkillFileBytes) throw fileTooLargeError(file.path);
    }
  }

  const manifest = files.find((f) => f.path === SKILL_MANIFEST_FILENAME)!;
  if (manifest.data.includes(0)) {
    throw new HttpError(400, "invalid_skill", "SKILL.md 必须是 UTF-8 编码的文本内容");
  }
  const manifestContent = manifest.data.toString("utf8");
  const { name, description } = validateSkillContent(manifestContent, "上传");

  const extraFiles: Array<{ path: string; data: Buffer }> = [];
  for (const file of files) {
    if (file.path === SKILL_MANIFEST_FILENAME) continue;
    const text = decodeUtf8Text(file.data);
    if (text !== null) {
      const hits = dlpScan(text, "high");
      if (hits.length > 0) {
        throw new HttpError(
          400,
          "skill_contains_secret",
          `文件「${file.path}」中疑似包含密钥（${hits.map((h) => h.label).join("、")}），请移除后再上传`,
        );
      }
    }
    extraFiles.push({ path: file.path, data: file.data });
  }
  return { name, description, manifestContent, files: extraFiles };
}
