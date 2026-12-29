import assert from "node:assert/strict";

process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.CREDENTIALS_ENC_KEY ??= "0".repeat(64);

const { pool } = await import("../src/db");
const { createDependencyRequest } = await import("../src/dependency-requests");
const { loadRepositoryCredentials } = await import("../src/dependency-adapter-utils");
const { fakeRecorder } = await import("./it-harness");

let insertedValues: unknown[] = [];
pool.query = (async (text: string, values: unknown[] = []) => {
  if (text.startsWith("SELECT id FROM runs")) return { rows: [{ id: "run-1" }] };
  if (text.startsWith("SELECT * FROM dependency_repositories")) return { rows: [] };
  if (text.startsWith("INSERT INTO dependency_requests")) {
    const match = text.match(/INSERT INTO dependency_requests\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/s);
    assert.ok(match, "INSERT 语句应包含列清单与 VALUES");
    const columns = match[1]!.split(",").map((item) => item.trim());
    const expressions = match[2]!.split(",").map((item) => item.trim());
    assert.equal(expressions.length, columns.length, "INSERT 目标列数必须与 VALUES 表达式数一致");
    const placeholders = [...text.matchAll(/\$(\d+)/g)].map((item) => Number(item[1]));
    assert.equal(Math.max(...placeholders), values.length, "SQL 占位符数量必须与参数数组长度一致");
    assert.equal(new Set(placeholders).size, values.length, "每个参数都必须被 SQL 引用");
    insertedValues = values;
    return {
      rows: [
        {
          id: "request-1",
          project_id: values[0],
          conversation_id: values[1],
          run_id: values[2],
          tool_call_id: values[3],
          name: values[4],
          version: values[5],
          reason: values[6],
          status: values[7],
          ecosystem: values[8],
          dependencies: JSON.parse(String(values[9])),
          repositories: JSON.parse(String(values[10])),
          candidate_repositories: JSON.parse(String(values[11])),
          one_time_repositories: [],
          execution_mode: "blocking",
          resolved_artifacts: [],
          risk_flags: [],
          lock_diff: {},
          staging_ready: false,
          decision: null,
          decided_by: null,
          decided_at: null,
          error: null,
          started_at: null,
          finished_at: null,
          created_at: new Date(),
          updated_at: new Date(),
        },
      ],
    };
  }
  throw new Error(`未预期的 SQL：${text}`);
}) as typeof pool.query;

try {
  const recorder = fakeRecorder().recorder;
  const request = await createDependencyRequest(
    "project-1",
    "conversation-1",
    "run-1",
    "call-1",
    {
      reason: "安装 Three.js 及类型声明，用于制作 3D 示例页面",
      ecosystem: "npm",
      repository: {
        name: "npmjs",
        trustMode: "source_only",
        repositoryKind: "remote",
      },
      dependencies: [
        {
          name: "three",
          version: "0.180.0",
          downloadUrl: "https://registry.npmjs.org/three/-/three-0.180.0.tgz",
          dependencyUrl: "https://registry.npmjs.org/three",
        },
        {
          name: "@types/three",
          version: "0.180.0",
          downloadUrl: "https://registry.npmjs.org/@types/three/-/three-0.180.0.tgz",
          dependencyUrl: "https://registry.npmjs.org/@types/three",
        },
      ],
    },
    recorder,
  );
  assert.equal(insertedValues.length, 12);
  assert.equal(request.status, "pending_repository_approval");
  assert.equal(request.ecosystem, "npm");
  assert.equal(request.dependencies.length, 2);
  assert.equal(request.candidate_repositories.length, 2);
  assert.equal(request.candidate_repositories[0]!.url, "https://registry.npmjs.org/three");
  console.log("✓ 依赖申请 INSERT 列数与 VALUES 参数一致，双依赖快照可正确写入");

  const credentialQueries: unknown[] = [];
  pool.query = (async (text: string, values: unknown[] = []) => {
    if (!text.startsWith("SELECT auth_type")) throw new Error(`未预期的 SQL：${text}`);
    assert.match(String(values[0]), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    credentialQueries.push(values[0]);
    return { rows: [] };
  }) as typeof pool.query;
  const credentials = await loadRepositoryCredentials([
    { id: "11111111-1111-4111-8111-111111111111" } as any,
    { id: "one-time-artifact:1" } as any,
    { id: "one-time:candidate:1" } as any,
  ]);
  assert.deepEqual(credentialQueries, ["11111111-1111-4111-8111-111111111111"]);
  assert.equal(credentials.size, 0);
  console.log("✓ 一次性规则不查询 UUID 凭据表，避免 one-time-artifact 报错");
} finally {
  await pool.end();
}
console.log("ALL PASSED");
