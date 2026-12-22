/**
 * 「从历史版本继续创作」：把某版本的 source.zip 重放回工作区，再走与生成完全相同的
 * 发布链路（独立构建 + 门禁 + 事务写版本）发布为新版本。不调模型，不花 token。
 *
 * 为什么仍走 worker 队列：API 不该碰工作区；而且必须与生成任务互斥
 * （runs_one_active_per_project 天然保证）。
 *
 * 为什么换新 agent 会话：旧会话的记忆里是 v6 的代码，工作区却回到 v4，
 * 继续用旧会话模型会「记得」不存在的东西。
 *
 * 失败安全：先把现有 site/ 整体 rename 到备份（同文件系统，瞬时），任何一步失败
 * 都把备份挪回去，工作区不会卡在半成品。
 */
import { randomUUID } from "node:crypto";
import { cp, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { pool } from "./db";
import { runTmpDir, siteDir, storageDir } from "./paths";
import { publishVersion } from "./publish";
import { runOneShot, seedSite } from "./sandbox";
import { fixOwnership, type RunRow } from "./workspace";

export class RestoreSourceMissingError extends Error {
  readonly code = "version_source_missing";
  constructor(message = "该版本没有源码包，无法恢复") {
    super(message);
    this.name = "RestoreSourceMissingError";
  }
}

/**
 * 重放 source.zip 到 site/，返回发布的版本号与来源版本号。
 * 调用方负责事件与 runs 状态；这里只做文件操作 + 换会话 + 发布。
 */
export async function restoreSiteFromVersion(run: RunRow): Promise<{
  versionId: string;
  versionNo: number;
  sourceVersionNo: number;
}> {
  if (!run.restoreFromVersionId) throw new Error("restore run without restoreFromVersionId");

  const { rows } = await pool.query<{ source_key: string | null; version_no: number }>(
    "SELECT source_key, version_no FROM versions WHERE id = $1 AND project_id = $2",
    [run.restoreFromVersionId, run.projectId],
  );
  const source = rows[0];
  if (!source?.source_key) throw new RestoreSourceMissingError();
  const sourceZip = path.join(storageDir, source.source_key);

  const site = siteDir(run.projectId);
  const tmp = path.join(runTmpDir(run.projectId), "restore");
  const backup = path.join(tmp, "site-backup");
  await rm(tmp, { recursive: true, force: true });
  await mkdir(tmp, { recursive: true });

  // 1. 现有工作区整体挪到备份（原子），这是失败时的还原点
  let backedUp = false;
  try {
    await rename(site, backup);
    backedUp = true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }

  try {
    // 2. 从模板播种一份干净的 site/：拿到 node_modules 与构建配置
    await seedSite(run.projectId);
    // 3. 解压覆盖（一次性容器：断网、只读根、加固 flag）。
    //    source.zip 以独立只读 bind mount 挂进来：解压容器对源码包只有读权限
    await runOneShot({
      projectId: run.projectId,
      containerWorkdir: "/workspace/site",
      command: ["sh", "-lc", "unzip -oq /restore/source.zip -d /workspace/site"],
      user: "1000:1000",
      memoryMb: 512,
      timeoutMs: 2 * 60 * 1000,
      readOnlyMounts: [{ host: sourceZip, container: "/restore/source.zip" }],
    });
    await fixOwnership(run.projectId);

    // 4. 换新会话：旧会话记忆里的代码与新工作区不一致。
    //    放在发布前——发布失败会回滚工作区，会话也不该动
    const newSessionId = randomUUID();

    // 5. 与生成完全相同的发布链路：独立构建 + 门禁 + 事务写版本
    const published = await publishVersion(run);
    await pool.query(
      "UPDATE versions SET restored_from_version_id = $2 WHERE id = $1",
      [published.versionId, run.restoreFromVersionId],
    );
    await pool.query(
      `UPDATE projects
          SET agent_session_id = $2, session_stats = $3::jsonb,
              session_stats_updated_at = now(), updated_at = now()
        WHERE id = $1`,
      [
        run.projectId,
        newSessionId,
        JSON.stringify({
          sessionId: newSessionId,
          userMessages: 0,
          assistantMessages: 0,
          toolCalls: 0,
          totalMessages: 0,
          tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          cost: 0,
          contextUsage: null,
          resetFromRestore: true,
        }),
      ],
    );
    return { ...published, sourceVersionNo: source.version_no };
  } catch (err) {
    // 失败：把备份挪回去，工作区回到恢复前；用户看到的是一次失败的运行，而不是一个坏掉的项目
    await rm(site, { recursive: true, force: true });
    if (backedUp) {
      await rename(backup, site).catch(() =>
        cp(backup, site, { recursive: true }).catch(() => {}),
      );
    }
    throw err;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
