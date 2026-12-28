import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pool } from "./db";
import { loadRepositoryCredentials, repositoryNetworkTargets, writeCaBundles } from "./dependency-adapter-utils";
import type { DependencyRepositoryRow } from "./dependency-repositories";
import { dependencyInstallDir } from "./paths";
import { runDependencyContainer } from "./sandbox";
import { chownRecursive } from "./workspace";

interface TestRow {
  id: string;
  repository_id: string;
}

export async function executeNextRepositoryTest(): Promise<boolean> {
  const { rows } = await pool.query<TestRow>(
    `UPDATE dependency_repository_tests SET status = 'running', started_at = now()
      WHERE id = (SELECT id FROM dependency_repository_tests WHERE status = 'queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)
        AND status = 'queued'
      RETURNING id, repository_id`,
  );
  const test = rows[0];
  if (!test) return false;
  const root = dependencyInstallDir(`repository-test-${test.id}`);
  try {
    const { rows: repositories } = await pool.query<DependencyRepositoryRow>(
      "SELECT * FROM dependency_repositories WHERE id = $1",
      [test.repository_id],
    );
    const repository = repositories[0];
    if (!repository) throw new Error("依赖仓库不存在");
    const credentials = await loadRepositoryCredentials([repository]);
    const credential = credentials.get(repository.id);
    const configDir = path.join(root, "config");
    const staging = path.join(root, "site");
    const cache = path.join(root, "cache");
    await mkdir(configDir, { recursive: true });
    await mkdir(staging, { recursive: true });
    await mkdir(cache, { recursive: true });
    const authorization = credential
      ? credential.authType === "bearer"
        ? `Bearer ${credential.secret}`
        : `Basic ${Buffer.from(`${credential.username ?? ""}:${credential.secret}`).toString("base64")}`
      : null;
    await writeFile(path.join(configDir, "test.json"), JSON.stringify({ url: repository.url, authorization }), {
      mode: 0o644,
    });
    const ca = await writeCaBundles(root, credentials);
    await chownRecursive(root);
    const script = `const c=JSON.parse(require('fs').readFileSync('/phalanx-config/test.json','utf8'));fetch(c.url,{headers:c.authorization?{authorization:c.authorization}:{},redirect:'follow'}).then(r=>{if(r.status>=400)throw new Error('HTTP '+r.status);console.log('HTTP '+r.status)}).catch(e=>{console.error(e.message);process.exitCode=1})`;
    await runDependencyContainer({
      containerName: `phalanx-dependency-test-${test.id}`,
      stagingSiteDir: staging,
      cacheDir: cache,
      command: ["node", "-e", script],
      network: "registry",
      networkTargets: repositoryNetworkTargets([repository]),
      configDir,
      secretDir: ca.dir,
      extraEnv: ca.env,
    });
    await pool.query("UPDATE dependency_repository_tests SET status = 'succeeded', finished_at = now() WHERE id = $1", [
      test.id,
    ]);
  } catch (error) {
    await pool.query(
      "UPDATE dependency_repository_tests SET status = 'failed', error = $2, finished_at = now() WHERE id = $1",
      [test.id, (error as Error).message.slice(0, 1000)],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  return true;
}
