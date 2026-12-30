import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { encryptSecret } from "../packages/shared/src/crypto";

const DATABASE_URL = process.env.LOCAL_PREVIEW_DATABASE_URL ?? "postgresql://phalanx_preview:local_preview_only@127.0.0.1:55432/phalanx_preview";
const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));
const DATA_DIR = path.resolve(process.env.LOCAL_PREVIEW_DATA_DIR ?? path.join(REPO_ROOT, ".local-preview", "data"));
const API_URL = process.env.LOCAL_PREVIEW_API_URL ?? "http://localhost:3000";
const EMAIL = "demo@phalanx.local";
const PASSWORD = "Preview123!";
const INVITE = "LOCAL-PREVIEW-2026";
const ENC_KEY = process.env.CREDENTIALS_ENC_KEY ?? "01".repeat(32);
const dbUrl = new URL(DATABASE_URL);
if (!["127.0.0.1", "localhost"].includes(dbUrl.hostname) || dbUrl.port !== "55432") throw new Error("种子脚本只允许连接本机 55432 端口的预览数据库");
if (!DATA_DIR.includes(`${path.sep}.local-preview${path.sep}`)) throw new Error("种子脚本只允许写入项目内 .local-preview/data");

const require = createRequire(new URL("../apps/worker/package.json", import.meta.url));
const { strToU8, zipSync } = createRequire(new URL("../apps/api/package.json", import.meta.url))("fflate") as typeof import("fflate");
const { Pool } = require("pg");
const pool = new Pool({ connectionString: DATABASE_URL });
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const ids = {
  project: "10000000-0000-4000-8000-000000000001",
  session: "10000000-0000-4000-8000-000000000100",
  sessionDerived: "10000000-0000-4000-8000-000000000101",
  credential: "20000000-0000-4000-8000-000000000001",
  material: "30000000-0000-4000-8000-000000000001",
  r1: "40000000-0000-4000-8000-000000000001",
  r2: "40000000-0000-4000-8000-000000000002",
  r3: "40000000-0000-4000-8000-000000000003",
  r4: "40000000-0000-4000-8000-000000000004",
  r5: "40000000-0000-4000-8000-000000000005",
  dependency: "70000000-0000-4000-8000-000000000001",
  c1: "60000000-0000-4000-8000-000000000001",
  c2: "60000000-0000-4000-8000-000000000002",
  c3: "60000000-0000-4000-8000-000000000003",
};
const materialMarkdown = "# 会员运营方案\n\n- 会员分层与权益体系\n- 门店经营指标\n- 分阶段演示与经营复盘\n";
const appSource = `import { useState } from 'react';\nexport default function App() {\n  const [store, setStore] = useState('全部门店');\n  return <main><h1>会员运营方案</h1><select onChange={e => setStore(e.target.value)}><option>旗舰店</option></select><p>{store}经营看板</p></main>;\n}\n`;
const attachment = "# 门店经营摘要\n\n新增门店维度指标与分层经营看板。\n";
function previewHtml(): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>会员运营方案</title><style>*{box-sizing:border-box}body{margin:0;font-family:Arial;color:#17382c;background:#f5f1e8}.hero{padding:52px;background:linear-gradient(135deg,#17382c,#2f5d47);color:white}.hero h1{font:42px Georgia;line-height:1.2}.hero p{opacity:.8}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;padding:26px}.card{background:white;border:1px solid #ddd4c6;border-radius:14px;padding:22px}.num{font:32px Georgia;color:#a66b35}.panel{margin:0 26px 26px;padding:22px;background:white;border-radius:14px}.bar{height:9px;background:#e9e3d9;margin:14px 0}.bar i{display:block;height:100%;background:#2f5d47}button{padding:10px 18px;border:0;border-radius:20px;background:#b07c43;color:white}</style></head><body><section class="hero"><small>MEMBERSHIP OPERATIONS</small><h1>让每一家门店，<br>都拥有可增长的会员关系。</h1><p>会员分层 · 权益体系 · 门店执行 · 经营复盘</p><button id="demo">开始演示</button><span id="state"></span></section><section class="grid"><div class="card"><div class="num">68%</div><p>活跃会员占比</p></div><div class="card"><div class="num">3.4×</div><p>高价值会员复购</p></div><div class="card"><div class="num">+24%</div><p>权益核销提升</p></div></section><section class="panel"><b>门店分层经营看板</b><div class="bar"><i style="width:78%"></i></div><div class="bar"><i style="width:56%"></i></div><div class="bar"><i style="width:88%"></i></div></section><script>document.getElementById('demo').onclick=()=>document.getElementById('state').textContent=' · 演示进行中';</script></body></html>`;
}
async function write(root: string, relative: string, content: string | Buffer): Promise<void> {
  const target = path.join(root, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
}

async function main() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO invites (code, note, expires_at) VALUES ($1, $2, now() + interval '30 days') ON CONFLICT (code) DO NOTHING`, [INVITE, "本地预览演示账号"]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  const existing = await pool.query("SELECT id FROM users WHERE email = $1", [EMAIL]);
  if (existing.rowCount === 0) {
    const response = await fetch(`${API_URL}/api/register`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "演示用户", email: EMAIL, password: PASSWORD, inviteCode: INVITE }),
    });
    if (!response.ok) throw new Error(`注册演示账号失败：${response.status} ${await response.text()}`);
  }
  const [{ id: userId }] = (await pool.query("SELECT id FROM users WHERE email = $1", [EMAIL])).rows;
  if (!userId) throw new Error("演示用户未落库");

  const sourceKey = `storage/runs/${ids.project}/${ids.r4}/source/src/App.tsx`;
  const beforeKey = `storage/runs/${ids.project}/${ids.r4}/before/site/src/App.tsx`;
  const artifactKey = `storage/runs/${ids.project}/${ids.r4}/artifacts/门店经营摘要.md`;
  const inputKey = `storage/uploads/${ids.project}/${ids.material}/original.md`;
  const mdKey = `storage/materials/${ids.project}/${ids.material}.md`;
  const previewKey = `previews/${ids.project}/${ids.r4}/index.html`;
  await write(DATA_DIR, sourceKey, appSource);
  await write(DATA_DIR, beforeKey, "export default function App() { return <main>初版</main>; }\n");
  await write(DATA_DIR, artifactKey, attachment);
  await write(DATA_DIR, inputKey, materialMarkdown);
  await write(DATA_DIR, mdKey, materialMarkdown);
  await write(DATA_DIR, previewKey, previewHtml());
  await write(DATA_DIR, `storage/runs/${ids.project}/${ids.r4}/source.zip`, Buffer.from(zipSync({ "src/App.tsx": strToU8(appSource) })));

  await client.query("BEGIN");
  try {
    await client.query("DELETE FROM projects WHERE id = $1", [ids.project]);
    await client.query("UPDATE provider_credentials SET is_default = false WHERE user_id = $1", [userId]);
    await client.query(
      `INSERT INTO provider_credentials
        (id, user_id, provider, label, api_key_enc, key_last4, default_model, thinking_level, is_default)
       VALUES ($1,$2,'anthropic','本地演示（不可调用）',$3,'fake','claude-sonnet-4-5','medium',true)
       ON CONFLICT (id) DO UPDATE SET is_default = true, label = EXCLUDED.label`,
      [ids.credential, userId, encryptSecret("local-preview-fake-key", ENC_KEY)],
    );
    await client.query(
      `INSERT INTO projects (id, owner_id, name, goal)
       VALUES ($1,$2,'会员运营方案演示','面向连锁零售客户的产品方案呈现')`,
      [ids.project, userId],
    );
    await client.query(
      `INSERT INTO materials
        (id, project_id, uploaded_by, filename, ext, mime, size_bytes, sha256, storage_key, md_key, status)
       VALUES ($1,$2,$3,'会员运营方案.md','md','text/markdown',$4,$5,$6,$7,'ready')`,
      [ids.material, ids.project, userId, Buffer.byteLength(materialMarkdown), sha(materialMarkdown), inputKey.slice(8), mdKey.slice(8)],
    );
    await client.query(
      `INSERT INTO project_conversations (id,project_id,user_id,name,agent_session_id,current_entry_id,updated_at)
       VALUES ($1,$2,$3,'会员运营方案',$4,'r5-assistant',now())`,
      [ids.c1, ids.project, userId, ids.session],
    );
    const specs = [
      { id: ids.r1, status: "succeeded", prompt: "为连锁零售客户生成会员运营方案演示站", start: "r1-user", end: "r1-assistant", parent: null, hours: 5 },
      { id: ids.r2, status: "succeeded", prompt: "增加门店分层经营看板", start: "r2-user", end: "r2-assistant", parent: "r1-assistant", hours: 4 },
      { id: ids.r3, status: "failed", prompt: "尝试增加错误的数据筛选", start: "r3-user", end: "r3-assistant", parent: "r2-assistant", hours: 3 },
      { id: ids.r4, status: "succeeded", prompt: "修复筛选交互并完善经营复盘", start: "r4-user", end: "r4-assistant", parent: "r3-assistant", hours: 2 },
      { id: ids.r5, status: "waiting_approval", prompt: "增加更精细的数据分组与去重", start: "r5-user", end: "r5-assistant", parent: "r4-assistant", hours: 1 },
    ];
    for (const run of specs) {
      const created = new Date(Date.now() - run.hours * 3600_000);
      const finished = new Date(created.getTime() + 86_000);
      await client.query(
        `INSERT INTO runs
          (id,project_id,user_id,conversation_id,status,prompt,material_ids,agent_session_id,start_entry_id,end_entry_id,
           provider,model,thinking_level,credential_id,input_tokens,output_tokens,cost_usd,turn_count,tool_call_count,
           started_at,finished_at,duration_ms,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'anthropic','claude-sonnet-4-5','medium',$11,
                 18240,4260,0.1264,2,2,$12,$13,86400,$14,now())`,
        [run.id, ids.project, userId, ids.c1, run.status, run.prompt, [ids.material], ids.session, run.start, run.end,
          ids.credential, created, finished, created],
      );
      if (run.status === "failed") await client.query("UPDATE runs SET error_code='gate_failed', error_message='构建验收未通过：筛选区域缺少有效交互' WHERE id=$1", [run.id]);
      await client.query(
        `INSERT INTO run_session_entries (run_id,entry_id,parent_entry_id,entry_type,role,entry_timestamp,payload)
         VALUES ($1,$2,$3,'message','user',$4,$5),($1,$6,$2,'message','assistant',$4,$7)`,
        [run.id, run.start, run.parent, created, JSON.stringify({ message: { role: "user", content: [{ type: "text", text: run.prompt }] } }),
          run.end, JSON.stringify({ message: { role: "assistant", content: [{ type: "text", text: run.status === "failed" ? "本次修改未通过验收。" : "演示站已完成。" }] } })],
      );
      const finalText = run.status === "failed" ? "修改未通过验收。" : "演示站已完成。\n\n- 建立会员分层与权益展示\n- 加入经营指标切换\n- 已通过独立构建与站点验收";
      const events = [
        ["status", { status: "preparing" }],
        ["stage", { stage: "analyze", label: "分析材料与需求" }],
        ["status", { status: "running" }],
        ["thinking_delta", { delta: "我先梳理会员运营的核心卖点，再确定页面的信息层级与演示节奏。", turnSeq: 1, messageSeq: 1, contentIndex: 0 }],
        ["tool_activity", { tool: "read", label: "读取文件", state: "start", toolCallId: `read-${run.id}`, turnSeq: 1, detail: "inputs/01-会员方案.md", input: { path: "inputs/01-会员方案.md" } }],
        ["tool_activity", { tool: "read", label: "读取文件", state: "end", toolCallId: `read-${run.id}`, turnSeq: 1, durationMs: 38, isError: false, output: { content: [{ type: "text", text: "会员分层、权益体系、门店执行与运营指标……" }] } }],
        ["tool_activity", { tool: "bash", label: "运行命令", state: "start", toolCallId: `build-${run.id}`, turnSeq: 2, detail: "npm run build", input: { command: "npm run build" } }],
        ["tool_activity", { tool: "bash", label: "运行命令", state: "end", toolCallId: `build-${run.id}`, turnSeq: 2, durationMs: 1240, isError: run.status === "failed", output: { content: [{ type: "text", text: run.status === "failed" ? "gate failed" : "✓ built in 1.24s" }] } }],
        ["message", { turnSeq: 2, messageSeq: 2, stopReason: run.status === "failed" ? "error" : "stop", content: [{ type: "thinking", thinking: "材料信息已经齐全，接下来生成页面并执行构建校验。" }, { type: "text", text: finalText }] }],
        ...(run.status === "failed" ? [["error", { code: "gate_failed", message: "构建验收未通过：筛选区域缺少有效交互" }]] : []),
        ["status", { status: run.status, runId: run.id }],
      ] as Array<[string, Record<string, unknown>]>;
      let seq = 0;
      for (const [kind, payload] of events) await client.query("INSERT INTO run_events (run_id,seq,kind,payload) VALUES ($1,$2,$3,$4)", [run.id, ++seq, kind, JSON.stringify(payload)]);
    }

    await client.query(
      `INSERT INTO dependency_requests
        (id,project_id,conversation_id,run_id,tool_call_id,name,version,reason,status,ecosystem,dependencies,candidate_repositories)
       VALUES ($1,$2,$3,$4,'mcp-call-demo-dependency','lodash-es','4.17.21',$5,'pending_repository_approval','npm',$6::jsonb,$7::jsonb)`,
      [ids.dependency, ids.project, ids.c1, ids.r5, "需要对门店经营数据进行稳定分组和去重；现有模板依赖没有同等实现，选择 npm 官方精确版本。", JSON.stringify([{
        name: "lodash-es",
        version: "4.17.21",
        dependencyUrl: "https://registry.npmjs.org/lodash-es",
        downloadUrl: "https://registry.npmjs.org/lodash-es/-/lodash-es-4.17.21.tgz",
      }]), JSON.stringify([{
        id: "one-time:candidate:1",
        ecosystem: "npm",
        name: "npm lodash-es",
        url: "https://registry.npmjs.org/lodash-es",
        repositoryKind: "remote",
        trustMode: "namespace_only",
        namespaceRules: [],
        artifactHosts: [],
        networkCidrs: [],
        allowSnapshots: false,
        enabled: true,
      }])],
    );
    await client.query("UPDATE runs SET resume_dependency_request_id = $2 WHERE id = $1", [ids.r5, ids.dependency]);

    const derivedConversations = [
      { id: ids.c2, name: "门店经营看板 · 派生", sessionId: ids.sessionDerived, entryId: "r2-assistant" },
      { id: ids.c3, name: "品牌视觉备选 · 派生", sessionId: null, entryId: null },
    ];
    for (const derived of derivedConversations) {
      await client.query(
        `INSERT INTO project_conversations
          (id,project_id,user_id,name,agent_session_id,current_entry_id,
           derived_from_conversation_id,derived_from_session_id,derived_from_entry_id,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'r2-assistant',now() - interval '1 hour')`,
        [derived.id, ids.project, userId, derived.name, derived.sessionId, derived.entryId,
          ids.c1, ids.session],
      );
    }

    const fileRows = [
      ["source", "src/App.tsx", "modified", sourceKey, beforeKey, null, "text/plain", appSource, "code"],
      ["artifact", "门店经营摘要.md", "added", artifactKey, null, null, "text/markdown", attachment, "markdown"],
      ["input", "会员运营方案.md", "unchanged", inputKey, null, ids.material, "text/markdown", materialMarkdown, "markdown"],
      ["build", "index.html", "unchanged", previewKey, null, null, "text/html", previewHtml(), "html"],
    ] as const;
    for (const [category, filePath, changeType, storageKey, previousKey, materialId, mime, content, previewKind] of fileRows) {
      await client.query(
        `INSERT INTO run_files
          (run_id,category,path,change_type,storage_key,before_storage_key,material_id,mime,size_bytes,sha256,preview_kind,metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'{}')`,
        [ids.r4, category, filePath, changeType, storageKey, previousKey, materialId, mime, Buffer.byteLength(content), sha(content), previewKind],
      );
    }
    await client.query("UPDATE projects SET current_preview_run_id = $2 WHERE id = $1", [ids.project, ids.r4]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  console.log("本地会话预览数据已生成");
  console.log(`登录：${EMAIL} / ${PASSWORD}`);
  console.log(`项目：/projects/${ids.project}`);
}

main().finally(() => pool.end());
