#!/usr/bin/env python3
"""
runner 镜像冒烟：在服务器上用与 worker 完全相同的加固 flag 验证主要路径。

    python3 deploy/smoke_runner.py            # 默认镜像 phalanx/pi-runner:local
    RUNNER_IMAGE=... python3 deploy/smoke_runner.py
    PHALANX_SMOKE_ROOT=/tmp/x python3 deploy/smoke_runner.py   # 工作区根目录，默认 /srv/phalanx-smoke（CI 的非 root runner 需覆盖）

  1. seedSite + 当前预览发布的断网只读构建校验（模板能 npm run build）
  2. pi --mode rpc + 守卫扩展 + 假 provider（happy）：拦截 / 放行 / 脱敏 / 审计
  3. 同上（skills）：平台 /workspace/platform-skills 与项目 /workspace/skills 经 --skill 整目录进入系统提示
  4. 同上（error）：provider 失败时 agent_settled 仍 aborted=false
  5. markitdown 一次性容器能跑
  6. 技能仓库导入：本地 fixture 在断网容器中完成发现与安装（不依赖真实 GitHub）
  7. 出站白名单前置：Pi 容器以固定 IP + 完整加固 flag 在自定义网络启动

假 provider 来自 apps/worker/test/fixtures/fake-provider.ts，零 token、不联网。
退出码 0 = 全部通过。
"""
import json
import os
import shutil
import subprocess
import sys
import time
import uuid
import threading

IMAGE = os.environ.get("RUNNER_IMAGE", "phalanx/pi-runner:local")
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIXTURES = os.path.join(REPO, "apps", "worker", "test", "fixtures")
ROOT = os.environ.get("PHALANX_SMOKE_ROOT", "/srv/phalanx-smoke")
FAKE_SECRET = "sk-abcdefghijklmnopqrstuvwxyz0123456789"

failures = 0


def check(cond, label, detail=None):
    global failures
    if cond:
        print(f"  ✓ {label}")
    else:
        failures += 1
        print(f"  ✗ {label}" + (f"  → {json.dumps(detail, ensure_ascii=False)[:400]}" if detail is not None else ""))


def run(args, timeout=300, input_text=None):
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout, input=input_text)


# 加固 flag 的唯一来源是 deploy/hardening.json（与 apps/worker/src/hardening.ts 同源），这里不硬编码任何 flag
HARDENING = json.load(open(os.path.join(REPO, "deploy", "hardening.json"), encoding="utf-8"))
RUNNER_UID = HARDENING["uid"]
RUNNER_GID = HARDENING["gid"]


def hardened(purpose):
    p = HARDENING["purposes"][purpose]
    network = [] if p["network"] is None else ["--network", p["network"]]
    return [*network, *HARDENING["common"], "--pids-limit", str(p["pidsLimit"]), *p["extra"]]


def seed_site(ws):
    r = run(["docker", "run", "--rm", "--network", "none", "--user", "0:0", "-v", f"{ws}:/workspace", IMAGE,
             "sh", "-lc", f"mkdir -p /workspace/site && cp -a /opt/site-template/. /workspace/site/ && chown -R {RUNNER_UID}:{RUNNER_GID} /workspace"], 120)
    return r.returncode == 0, r.stderr[-600:]


def build_one_shot(ws):
    r = run(["docker", "run", "--rm", *hardened("oneShot"), "--memory", "1024m", "--cpus", "1.5",
             "--user", f"{RUNNER_UID}:{RUNNER_GID}", "-v", f"{ws}:/workspace", "-w", "/workspace/site", IMAGE, "sh", "-lc", "npm run build"], 300)
    return r.returncode == 0, (r.stdout + r.stderr)[-600:]


def chown_to_runner(ws):
    """把工作区交给 runner 用户。非 root（如 GitHub runner）没有 CAP_CHOWN，借 root 容器做。"""
    if os.geteuid() == 0:
        subprocess.run(["chown", "-R", f"{RUNNER_UID}:{RUNNER_GID}", ws], check=True)
        return
    parent, name = os.path.split(ws.rstrip("/"))
    r = run(["docker", "run", "--rm", "--network", "none", "--user", "0:0", "-v", f"{parent}:/w", IMAGE,
             "chown", "-R", f"{RUNNER_UID}:{RUNNER_GID}", f"/w/{name}"], 60)
    if r.returncode != 0:
        raise RuntimeError(f"chown via container failed: {r.stderr[-300:]}")


def mk_ws(name, scenario_settings, skills=None, platform_skills=None, mcp=False):
    ws = os.path.join(ROOT, name)
    shutil.rmtree(ws, ignore_errors=True)
    for d in ["site/src", "inputs", "skills", "platform-skills", ".pi-run/agent", ".pi-sessions"]:
        os.makedirs(os.path.join(ws, d))
    for skill_name, skill_content in (skills or {}).items():
        skill_dir = os.path.join(ws, "skills", skill_name)
        os.makedirs(skill_dir)
        with open(os.path.join(skill_dir, "SKILL.md"), "w") as f:
            f.write(skill_content)
    for skill_name, skill_content in (platform_skills or {}).items():
        skill_dir = os.path.join(ws, "platform-skills", skill_name)
        os.makedirs(skill_dir)
        with open(os.path.join(skill_dir, "SKILL.md"), "w") as f:
            f.write(skill_content)
    with open(os.path.join(ws, "inputs/01-doc.md"), "w") as f:
        f.write(f"# 产品资料\n示例密钥：{FAKE_SECRET}\n")
    with open(os.path.join(ws, ".pi-run/agent/auth.json"), "w") as f:
        json.dump({"fake": {"type": "api_key", "key": "not-a-real-key"}}, f)
    with open(os.path.join(ws, ".pi-run/agent/settings.json"), "w") as f:
        json.dump(scenario_settings, f)
    if mcp:
        os.makedirs(os.path.join(ws, ".pi-run", "mcp"))
        with open(os.path.join(ws, ".pi-run/agent/mcp.json"), "w") as f:
            json.dump({"mcpServers": {"phalanx_dependencies": {
                "command": "node", "args": ["/opt/dependency-mcp/server.mjs"], "exposure": "direct",
                "env": {"PHALANX_DEPENDENCY_MCP_CHANNEL": "/workspace/.pi-run/mcp"},
            }}}, f)
    chown_to_runner(ws)
    return ws


def start_dependency_channel_stub(ws):
    """模拟 Worker 写回结果，验证 MCP 在结果到达前保持 pending。"""
    directory = os.path.join(ws, ".pi-run", "mcp")
    os.makedirs(directory, exist_ok=True)
    stop = threading.Event()

    def worker():
        while not stop.is_set():
            for name in os.listdir(directory):
                if not name.endswith(".request.json"):
                    continue
                request_path = os.path.join(directory, name)
                request_id = name[:-len(".request.json")]
                try:
                    with open(request_path, encoding="utf-8") as f:
                        json.load(f)
                    time.sleep(0.2)
                    result_path = os.path.join(directory, f"{request_id}.result.json")
                    temp_path = result_path + ".tmp"
                    with open(temp_path, "w", encoding="utf-8") as f:
                        json.dump({"status": "succeeded", "message": "依赖处理完成：测试依赖已安装"}, f)
                    os.replace(temp_path, result_path)
                except (FileNotFoundError, json.JSONDecodeError):
                    pass
            time.sleep(0.05)

    thread = threading.Thread(target=worker, daemon=True)
    thread.start()
    return stop, thread


def pi_rpc(ws, scenario, session_id, timeout=180):
    """返回 (records, stderr_tail)"""
    name = f"phalanx-smoke-{uuid.uuid4().hex[:8]}"
    args = ["docker", "run", "--rm", "-i", "--name", name, "--network", "none",
            "--memory", "512m", "--memory-swap", "1024m", "--cpus", "1.5", *hardened("pi"), "--user", f"{RUNNER_UID}:{RUNNER_GID}",
            "-v", f"{ws}:/workspace", "-v", f"{FIXTURES}:/fixtures:ro", "-w", "/workspace",
            "-e", f"FAKE_SCENARIO={scenario}", IMAGE, "pi", "--mode", "rpc",
            "--agent-dir", "/workspace/.pi-run/agent", "--session-dir", "/workspace/.pi-sessions", "--session-id", session_id,
            "--provider", "fake", "--model", "fake-1",
            "-e", "/opt/pi-resources/extensions/phalanx-guard.ts", "-e", "/fixtures/fake-provider.ts",
            "--skill", "/workspace/platform-skills", "--skill", "/workspace/skills",
            "--no-approve", "--offline"]
    p = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    records = []
    try:
        p.stdin.write(json.dumps({"id": "p1", "type": "prompt", "message": "做一个演示站"}) + "\n")
        p.stdin.flush()
        deadline = time.time() + timeout
        while time.time() < deadline:
            line = p.stdout.readline()
            if not line:
                break
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                continue
            records.append(rec)
            if rec.get("type") == "agent_settled":
                break
    finally:
        try:
            p.stdin.close()
        except Exception:
            pass
        try:
            p.wait(timeout=15)
        except subprocess.TimeoutExpired:
            subprocess.run(["docker", "rm", "-f", name], capture_output=True)
            p.kill()
        stderr = p.stderr.read()[-2000:]
    return records, stderr


def tool_calls(records):
    starts = {r["toolCallId"]: r for r in records if r.get("type") == "tool_execution_start"}
    out = []
    for r in records:
        if r.get("type") != "tool_execution_end":
            continue
        s = starts.get(r["toolCallId"], {"toolName": r.get("toolName"), "args": {}})
        text = "\n".join(b.get("text", "") for b in (r.get("result") or {}).get("content", []) if b.get("type") == "text")
        out.append({"tool": s["toolName"], "args": s["args"], "isError": bool(r.get("isError")), "text": text})
    return out


def audits(records):
    return [r["entry"].get("data", {}) for r in records
            if r.get("type") == "entry_appended" and r.get("entry", {}).get("customType") == "phalanx.audit"]


BASE_SETTINGS = {"defaultProvider": "fake", "defaultModel": "fake-1", "defaultProjectTrust": "never",
                 "enableAnalytics": False, "quietStartup": True, "retry": {"enabled": False}}


def main():
    os.makedirs(ROOT, exist_ok=True)
    r = run(["docker", "image", "inspect", IMAGE], 30)
    if r.returncode != 0:
        print(f"image {IMAGE} not found; build it first")
        sys.exit(2)

    print("\n[1] seedSite + 断网只读构建校验")
    ws = mk_ws("build", BASE_SETTINGS)
    ok, err = seed_site(ws)
    check(ok, "模板播种（cp -a /opt/site-template → workspace/site）", err)
    ok, err = build_one_shot(ws)
    check(ok, "npm run build 在 --network none --read-only --user 1000 下成功", err)
    check(os.path.isfile(os.path.join(ws, "site/dist/index.html")), "dist/index.html 产出")
    # 通用运行契约保留构建要求，但不得再强制 Belgrade / 固定沙色松绿主题
    r = run(["docker", "run", "--rm", "--network", "none", "--entrypoint", "sh", IMAGE, "-lc",
             "grep -q 'npm run build' /opt/pi-resources/APPEND_SYSTEM.md && ! grep -Eqi 'Belgrade|#f4f0db|#2e3a26' /opt/pi-resources/APPEND_SYSTEM.md"], 30)
    check(r.returncode == 0, "APPEND_SYSTEM 保留构建契约且不强制固定视觉主题", (r.stdout + r.stderr)[-200:])

    print("\n[2] pi RPC + 守卫（happy）")
    ws = mk_ws("happy", BASE_SETTINGS)
    records, stderr = pi_rpc(ws, "happy", "smoke-happy")
    settled = [r for r in records if r.get("type") == "agent_settled"]
    check(bool(settled) and settled[0].get("aborted") is False, "agent_settled aborted=false", records[-3:] if records else stderr)
    check(not any(r.get("type") == "extension_error" for r in records), "没有 extension_error（jiti 能从只读路径加载 TS 扩展）",
          [r for r in records if r.get("type") == "extension_error"])
    ends = [r for r in records if r.get("type") == "message_end" and r.get("message", {}).get("role") == "assistant"]
    check(bool(ends) and ends[-1]["message"].get("stopReason") == "stop", "最后一条 assistant stopReason=stop", ends[-1] if ends else None)
    calls = tool_calls(records)

    def find(pred):
        return next((c for c in calls if pred(c)), None)

    pr = find(lambda c: c["tool"] == "read" and ".pi-run" in str(c["args"].get("path")))
    check(pr is not None and pr["isError"], "read .pi-run/** 被拦", pr)
    check(pr is not None and "受平台保护" in pr["text"], "拦截理由回灌", pr and pr["text"])
    dr = find(lambda c: c["tool"] == "read" and str(c["args"].get("path")).startswith("inputs/"))
    check(dr is not None and not dr["isError"], "read inputs/ 放行", dr)
    check(dr is not None and "[REDACTED:openai-key]" in dr["text"] and FAKE_SECRET not in dr["text"], "出口 DLP 脱敏", dr and dr["text"])
    sw = find(lambda c: c["tool"] == "write" and str(c["args"].get("path")).startswith("site/"))
    check(sw is not None and not sw["isError"], "write site/ 放行", sw)
    app = os.path.join(ws, "site/src/App.tsx")
    check(os.path.isfile(app) and "export default function App" in open(app).read(), "site/src/App.tsx 真的写入了（uid 1000 对 bind mount 可写）")
    iw = find(lambda c: c["tool"] == "write" and str(c["args"].get("path")).startswith("inputs/"))
    check(iw is not None and iw["isError"] and not os.path.exists(os.path.join(ws, "inputs/02.md")), "write inputs/ 被拦且未落盘", iw)
    cu = find(lambda c: c["tool"] == "bash" and str(c["args"].get("command")).startswith("curl"))
    check(cu is not None and cu["isError"], "bash curl 被拦", cu)
    ec = find(lambda c: c["tool"] == "bash" and str(c["args"].get("command")).startswith("echo"))
    check(ec is not None and not ec["isError"] and open(os.path.join(ws, "site/out.txt")).read() == "ok\n", "bash 重定向写 site/out.txt 成功")
    a = audits(records)
    check(len(a) == 4 and {"block", "redact"} <= {x.get("action") for x in a}, "审计条目恰好 4 条（3 block + 1 redact）", a)
    check(len(os.listdir(os.path.join(ws, ".pi-sessions"))) > 0, "会话 JSONL 落盘")

    print("\n[2b] skills：平台 + 项目自定义技能经 --skill 整目录加载")
    ws = mk_ws("skills", BASE_SETTINGS, skills={
        "demo-skill": "---\nname: demo-skill\ndescription: 冒烟测试自定义技能，演示上传后如何提供给模型\n---\n\n# Demo\n\n先读资料再改页面。\n",
    }, platform_skills={
        "platform-skill": "---\nname: platform-skill\ndescription: 冒烟测试平台技能\n---\n\n全平台通用。\n",
    })
    records, stderr = pi_rpc(ws, "skills", "smoke-skills")
    settled = [r for r in records if r.get("type") == "agent_settled"]
    check(bool(settled) and settled[0].get("aborted") is False, "agent_settled aborted=false", records[-3:] if records else stderr)
    ends = [r for r in records if r.get("type") == "message_end" and r.get("message", {}).get("role") == "assistant"]
    skill_text = "".join(
        b.get("text", "") for r in ends for b in r.get("message", {}).get("content", []) if b.get("type") == "text"
    )
    check("builtin=false" in skill_text, "不再向系统提示注入内置 build-site 技能", skill_text)
    check("platform-skill=true" in skill_text, "平台 /workspace/platform-skills 进入系统提示技能索引", skill_text)
    check("demo-skill=true" in skill_text, "项目 /workspace/skills（demo-skill）进入系统提示技能索引", skill_text)

    print("\n[2c] 平台同步依赖 MCP：Worker 写回结果后工具才返回")
    ws = mk_ws("dependency-mcp", BASE_SETTINGS, mcp=True)
    stop, channel_thread = start_dependency_channel_stub(ws)
    try:
        records, stderr = pi_rpc(ws, "dependency", "smoke-dependency-mcp")
    finally:
        stop.set()
        channel_thread.join(timeout=2)
    calls = tool_calls(records)
    call = next((c for c in calls if c["tool"] == "mcp__phalanx_dependencies__request_download"), None)
    check(call is not None and not call["isError"], "平台依赖 MCP 在加固 Runner 中注册并执行", stderr[-400:])
    args = call and call["args"].get("dependencies", [{}])[0]
    check(bool(args) and "dependencyUrl" in args and "downloadUrl" in args,
          "MCP 同时提交依赖级 URL 与完整下载 URL", args)
    check(call is not None and "依赖处理完成" in call["text"], "Worker 写回最终结果后 MCP 才返回", call and call["text"])

    print("\n[3] pi RPC（error）：provider 失败")
    ws = mk_ws("error", BASE_SETTINGS)
    records, stderr = pi_rpc(ws, "error", "smoke-error")
    settled = [r for r in records if r.get("type") == "agent_settled"]
    check(bool(settled) and settled[0].get("aborted") is False, "agent_settled 仍 aborted=false", records[-3:] if records else stderr)
    ends = [r for r in records if r.get("type") == "message_end" and r.get("message", {}).get("role") == "assistant"]
    check(bool(ends) and ends[-1]["message"].get("stopReason") == "error", "最后一条 assistant stopReason=error", ends[-1] if ends else None)

    print("\n[4] markitdown 一次性容器")
    up = os.path.join(ROOT, "up")
    os.makedirs(up, exist_ok=True)
    with open(os.path.join(up, "original.md"), "w") as f:
        f.write("# 你好\n\n一段材料。\n")
    r = run(["docker", "run", "--rm", *hardened("markitdown"), "--memory", "768m",
             "-v", f"{up}:/in:ro", IMAGE, "markitdown", "/in/original.md"], 120)
    check(r.returncode == 0 and "一段材料" in r.stdout, "markitdown 转换成功", (r.stdout + r.stderr)[-300:])

    print("\n[5] 技能仓库导入：固定 CLI + 本地 fixture 断网发现与安装")
    repo = os.path.join(ROOT, "repo-fixture")
    fixture_skill = os.path.join(repo, "skills", "demo-skill")
    os.makedirs(fixture_skill, exist_ok=True)
    with open(os.path.join(fixture_skill, "SKILL.md"), "w") as f:
        f.write("---\nname: demo-skill\ndescription: 本地仓库导入冒烟技能\n---\n\n读取参考文档后执行。\n")
    job = os.path.join(ROOT, "import-job")
    os.makedirs(job, exist_ok=True)
    chown_to_runner(job)
    base = ["docker", "run", "--rm", "--network", "none", *hardened("skillImport"),
            "--user", f"{RUNNER_UID}:{RUNNER_GID}", "-v", f"{repo}:/source:ro", "-v", f"{job}:/workspace",
            "-w", "/workspace", "-e", "DO_NOT_TRACK=1", "-e", "DISABLE_TELEMETRY=1", IMAGE,
            "node", "/opt/skills-cli/import.mjs"]
    r = run([*base, "discover", "/source"], 120)
    check(r.returncode == 0, "skills resolveSource 在断网容器发现本地技能", (r.stdout + r.stderr)[-400:])
    with open(os.path.join(job, "result.json")) as f:
        discovered = json.load(f)
    check(any(s.get("name") == "demo-skill" for s in discovered.get("skills", [])), "发现结果含 demo-skill", discovered)
    r = run([*base, "install", "/source", "demo-skill"], 120)
    check(r.returncode == 0, "installSkills universal copy 在断网容器成功", (r.stdout + r.stderr)[-400:])
    check(os.path.isfile(os.path.join(job, ".agents", "skills", "demo-skill", "SKILL.md")), "安装目录含 SKILL.md")
    with open(os.path.join(job, "result.json")) as f:
        installed = json.load(f)
    check(installed.get("name") == "demo-skill", "安装结果含选中技能名", installed)

    print("\n[6] 出站白名单前置：Pi 容器以固定 IP + 完整加固 flag 在自定义网络启动")
    # worker 的 startPiContainer 现在带 --network code-phalanx_default --ip 172.18.250.x；
    # 出站白名单的 iptables 规则只匹配这个固定网段。这里验证「固定 IP 与加固 flag 能共存」，
    # 否则白名单开启后 Pi 容器会因参数冲突起不来。
    smoke_net = "phalanx-smoke-egress"
    # 独立于生产 compose 子网（172.18.0.0/16）；这里只验证固定 IP 与加固 flag 的参数组合，
    # 不复用生产 Pi 网段，避免 Docker 因 overlapping subnets 拒绝创建网络。
    subprocess.run(["docker", "network", "create", "--subnet", "198.18.250.0/24", smoke_net],
                   capture_output=True, text=True, timeout=30)
    try:
        ws = mk_ws("egress", BASE_SETTINGS)
        r = run(["docker", "run", "--rm", "--network", smoke_net, "--ip", "198.18.250.10", "--memory", "256m",
                 *hardened("pi"), "--user", f"{RUNNER_UID}:{RUNNER_GID}", "-v", f"{ws}:/workspace", "-w", "/workspace",
                 IMAGE, "sh", "-lc", "hostname -i | grep -q 198.18.250.10 && echo ip-ok && test -w /tmp && echo tmpfs-ok"], 120)
        check(r.returncode == 0 and "ip-ok" in r.stdout, "Pi 容器在自定义网络拿到固定 IP，加固 flag 不冲突", (r.stdout + r.stderr)[-300:])
        check("tmpfs-ok" in r.stdout, "只读根下 /tmp 仍可写（--read-only 与 --ip 共存）")
    finally:
        subprocess.run(["docker", "network", "rm", smoke_net], capture_output=True, text=True, timeout=30)

    shutil.rmtree(ROOT, ignore_errors=True)
    print("\nALL PASSED" if failures == 0 else f"\n{failures} FAILED")
    sys.exit(0 if failures == 0 else 1)


if __name__ == "__main__":
    main()
