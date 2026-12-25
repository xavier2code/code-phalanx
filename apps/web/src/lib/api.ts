export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function apiFetch<T>(
  path: string,
  init?: RequestInit & { json?: unknown },
): Promise<T> {
  const headers = new Headers(init?.headers);
  let body = init?.body;
  if (init?.json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(init.json);
  }
  const res = await fetch(path, { ...init, headers, body, credentials: "include" });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const err = (data ?? {}) as { error?: string; code?: string; message?: string };
    throw new ApiError(
      res.status,
      err.error ?? err.code ?? "request_failed",
      err.message ?? `请求失败 (${res.status})`,
    );
  }
  return data as T;
}

export interface UploadBundleEntry {
  file: File;
  /** 相对路径（保留顶层文件夹名，由服务端统一规范化/剥离） */
  path: string;
}

function xhrUpload<T>(
  path: string,
  form: FormData,
  opts?: { onProgress?: (percent: number) => void },
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", path);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable || e.total === 0) return;
      // 服务端开始解析前停在 99%，onload 成功后才到 100
      opts?.onProgress?.(Math.min(99, Math.round((e.loaded / e.total) * 100)));
    };
    xhr.onload = () => {
      let data: unknown = null;
      if (xhr.responseText) {
        try {
          data = JSON.parse(xhr.responseText);
        } catch {
          data = null;
        }
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        opts?.onProgress?.(100);
        resolve(data as T);
        return;
      }
      const err = (data ?? {}) as { error?: string; message?: string };
      reject(
        new ApiError(
          xhr.status,
          err.error ?? "request_failed",
          err.message ?? `上传失败 (${xhr.status})`,
        ),
      );
    };
    xhr.onerror = () => reject(new ApiError(0, "network_error", "网络异常，上传失败，请重试"));
    xhr.onabort = () => reject(new ApiError(0, "aborted", "上传已取消"));
    xhr.send(form);
  });
}

/** 单文件上传（multipart 字段名 file）。用 XHR 而非 fetch 以拿到上传进度百分比。 */
export function apiUpload<T>(
  path: string,
  file: File,
  opts?: { onProgress?: (percent: number) => void },
): Promise<T> {
  const form = new FormData();
  form.append("file", file);
  return xhrUpload<T>(path, form, opts);
}

/** 多文件上传（multipart 字段 files + paths JSON 数组，顺序对应）；用于整个技能文件夹。 */
export function apiUploadBundle<T>(
  path: string,
  entries: UploadBundleEntry[],
  opts?: { onProgress?: (percent: number) => void },
): Promise<T> {
  const form = new FormData();
  form.append("paths", JSON.stringify(entries.map((e) => e.path)));
  for (const entry of entries) {
    const filename = entry.path.split("/").pop() || entry.file.name;
    form.append("files", entry.file, filename);
  }
  return xhrUpload<T>(path, form, opts);
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  /** 头像地址（带版本号 query，由 /api/settings/avatar 管理）；未设置为 null */
  image: string | null;
  bio: string;
  role: "member" | "admin";
  status: string;
}

export async function fetchSession(): Promise<{ user: SessionUser } | null> {
  const res = await fetch("/api/auth/get-session", { credentials: "include" });
  if (!res.ok) return null;
  const data = (await res.json().catch(() => null)) as { user?: SessionUser } | null;
  return data?.user ? { user: data.user } : null;
}

export async function signInWithPassword(
  email: string,
  password: string,
  rememberMe = true,
): Promise<void> {
  await apiFetch("/api/auth/sign-in/email", {
    method: "POST",
    json: { email, password, rememberMe },
  });
}

export async function signOut(): Promise<void> {
  await apiFetch("/api/auth/sign-out", { method: "POST", json: {} });
}

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  INVALID_PASSWORD: "当前密码不正确",
  PASSWORD_TOO_SHORT: "新密码至少 10 位",
  PASSWORD_TOO_LONG: "新密码最多 128 位",
  CREDENTIAL_ACCOUNT_NOT_FOUND: "当前账号不支持密码登录",
  UNAUTHORIZED: "登录已过期，请重新登录",
};

function translateAuthError(err: unknown): unknown {
  if (err instanceof ApiError) {
    const message = AUTH_ERROR_MESSAGES[err.code];
    if (message) return new ApiError(err.status, err.code, message);
  }
  return err;
}

export async function changePassword(
  currentPassword: string,
  newPassword: string,
  revokeOtherSessions: boolean,
): Promise<void> {
  try {
    await apiFetch("/api/auth/change-password", {
      method: "POST",
      json: { currentPassword, newPassword, revokeOtherSessions },
    });
  } catch (err) {
    throw translateAuthError(err);
  }
}

export async function revokeOtherSessions(): Promise<void> {
  try {
    await apiFetch("/api/auth/revoke-other-sessions", { method: "POST", json: {} });
  } catch (err) {
    throw translateAuthError(err);
  }
}
