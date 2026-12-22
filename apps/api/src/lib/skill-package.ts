import { unzipSync, type UnzipFileInfo } from "fflate";
import { LIMITS, type RawSkillEntry } from "@phalanx/shared";
import { HttpError } from "./errors";

const MB = 1024 * 1024;

/**
 * 把技能 zip 解压为内存条目（不写盘），交给上传校验统一处理路径与内容。
 * 目录项跳过，符号链接与重复条目直接拒绝；解压前按 originalSize 累计卡住总大小，避免压缩炸弹。
 */
export function extractSkillZipEntries(zip: Uint8Array): RawSkillEntry<Buffer>[] {
  let total = 0;
  let overflow = false;
  let hasSymlink = false;
  let hasDuplicate = false;
  const seen = new Set<string>();
  let extracted: Record<string, Uint8Array>;
  try {
    extracted = unzipSync(zip, {
      filter: (file: UnzipFileInfo) => {
        if (file.name.endsWith("/")) return false;
        const mode = file.attrs >>> 16;
        if ((mode & 0o170000) === 0o120000) {
          hasSymlink = true;
          return false;
        }
        if (seen.has(file.name)) {
          hasDuplicate = true;
          return false;
        }
        seen.add(file.name);
        total += file.originalSize;
        if (total > LIMITS.maxSkillBundleBytes) {
          overflow = true;
          return false;
        }
        return true;
      },
    });
  } catch {
    throw new HttpError(400, "invalid_skill", "zip 压缩包无法解析或已损坏");
  }
  if (hasSymlink) {
    throw new HttpError(400, "invalid_skill", "技能包 zip 不允许包含符号链接");
  }
  if (hasDuplicate) {
    throw new HttpError(400, "invalid_skill", "技能包 zip 内存在重复文件");
  }
  if (overflow) {
    throw new HttpError(
      413,
      "skill_too_large",
      `技能包解压后总大小不能超过 ${Math.round(LIMITS.maxSkillBundleBytes / MB)}MB`,
    );
  }
  return Object.entries(extracted).map(([path, data]) => ({ path, data: Buffer.from(data) }));
}

/** 严格 UTF-8 文本才返回字符串；二进制（含 NUL 或非法 UTF-8）返回 null，跳过 DLP 文本扫描。 */
export function decodeUtf8Text(data: Buffer): string | null {
  if (data.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return null;
  }
}
