<p align="center">
  <img src="docs/assets/logo.svg" alt="Code Phalanx" width="560">
</p>

<p align="center">
  <a href="https://github.com/xavier2code/code-phalanx/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/xavier2code/code-phalanx/ci.yml?branch=main&style=flat-square&logo=githubactions&logoColor=white&label=CI" alt="CI status"></a>
  <a href="https://github.com/xavier2code/code-phalanx/stargazers"><img src="https://img.shields.io/github/stars/xavier2code/code-phalanx?style=flat-square&logo=github&color=1961d3&label=stars" alt="GitHub stars"></a>
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A524-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 24">
  <img src="https://img.shields.io/badge/pnpm-10-F69220?style=flat-square&logo=pnpm&logoColor=white" alt="pnpm 10">
  <img src="https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5">
  <img src="https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL 16">
  <img src="https://img.shields.io/badge/Docker%20Compose-ready-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker Compose">
  <img src="https://img.shields.io/badge/BYOK-bring%20your%20own%20key-1961d3?style=flat-square" alt="BYOK">
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

A self-hosted collaborative Agent development platform: teams work together in shared projects with per-user model keys, reference materials, prompt templates, reusable skills, continuous [pi-coding-agent](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) sessions, and versioned interactive web deliverables. Members can iterate together, review execution history, share results, and download source while Agent workspaces run in isolated containers.

- **Fully BYOK** (bring your own key): the platform ships no shared model key. Each user configures their own Anthropic / OpenAI / Google / DeepSeek / OpenRouter / Zhipu Z.AI / MiniMax / Kimi / Qwen or custom OpenAI-compatible endpoint in Settings (the last four use pi's built-in provider presets).
  - **Per-user keys are an intentional design decision — do not turn this into a shared key pool or admin-provisioned keys.** Model quota and concurrency are carried by each user's own account; sharing one key causes contention, provider rate limits, and murky billing and responsibility. `provider_credentials` is therefore strictly isolated by `user_id`, and admins cannot configure keys on a member's behalf (see rule 20 in `AGENTS.md`).
- Everything — database and middleware — is self-hosted on a single server (Postgres + Caddy + Docker Compose), with no external SaaS dependencies.
- Email + password authentication with invite-only registration (admins generate invite links); no corporate SSO.

> English is the primary README; the Chinese translation is [README.zh-CN.md](README.zh-CN.md). Internal engineering docs (`AGENTS.md`, `DESIGN.md`, `docs/backend.md`, `docs/pi-agent/`) are currently written in Simplified Chinese.

## Documentation map

| Document | Audience | Purpose |
|---|---|---|
| `README.md` / `README.zh-CN.md` | Users / contributors | Project front door: positioning, architecture, key design summary, local development, deployment steps, commands, roadmap |
| `AGENTS.md` | Coding agents, maintainers | Repository constraints: must-follow rules (learned in integration), common commands, code and commit conventions |
| `DESIGN.md` | Frontend developers | Design contract for `apps/web`: tokens, components, page rules, motion |
| [docs/backend.md](docs/backend.md) | Backend developers, troubleshooting | Single source of truth for the backend: data model and state machine, storage layout, run lifecycle, preview auth, API overview |
| [docs/architecture.svg](docs/architecture.svg) | Maintainers, new contributors | System architecture diagram (SVG): four layers, run & publish flows, preview isolation, egress boundaries |
| [docs/evolution.md](docs/evolution.md) | Maintainers, architects | Evolution from static delivery to general code workspaces, single-host fullstack previews, and external distributed runtime environments |
| [docs/feature-backlog.md](docs/feature-backlog.md) | Product, developers taking over new work | Design record and acceptance reference for Agent capability enhancements (follow-up suggestions, prompt optimization, goal-driven execution, skill self-evolution) — all implemented 2026-12-25 |
| [docs/pi-agent/](docs/pi-agent/README.md) | Developers who need to understand Pi | Chinese reference for the third-party dependency Pi 1.10.0 (not a code doc for this project) |
| `runner/resources/*.md` | Runtime injection for generated sites | Not project docs: system prompt and default design language; general delivery rules live here rather than in a built-in skill |

Real server addresses, SSH aliases, and DNS records are never written into this repository; they are kept only in `docs/ops.local.md` on the operator's machine, which is excluded by `.gitignore`.

## Architecture

![Code Phalanx architecture diagram](docs/architecture.svg)

Key design (summary; tables, state machine, run lifecycle, and API details are defined in [docs/backend.md](docs/backend.md)):

| Concern | Approach |
|---|---|
| Task queue | No Redis/MQ: the queue is the `runs` table with `FOR UPDATE SKIP LOCKED`, and a partial unique index guarantees at most one active run per project |
| Pi sandbox | Pi has no built-in sandbox, so the entire `pi --mode rpc` runs in a one-shot container (read-only root, cap-drop ALL, no-new-privileges, memory/CPU/pids limits, uid 1000) |
| Credential security | `api_key_enc` is encrypted at rest with AES-256-GCM; plaintext exists only in worker memory and the per-run temporary agent dir, and is deleted immediately in `finally` |
| Progress display | The worker normalizes raw Pi events into a non-technical user-facing event stream (phases, tool actions with redacted key arguments, text deltas, thinking, context compaction); the API replays it over SSE with `Last-Event-ID` support. Usage from pi's automatic compaction summary call also counts toward the run's usage and budget gates |
| Artifact publishing | The agent's self-reported build result is never trusted: the worker re-runs `npm run build` in an offline container, and only after it passes copies `dist/` into `previews/` and creates a source zip |
| Preview isolation | Dedicated subdomain `preview.xavier2book.site` + strict CSP; the site template uses `base: "./"` and no path routing, so it can be mounted under `/p/<pid>/<runId>/`. The platform login cookie is **not shared with the preview domain**: the platform entry point issues a 5-minute one-time grant, and `/access` on the preview domain exchanges it for its own 2-hour HttpOnly cookie; static requests are checked by Caddy `forward_auth`, while files are still served directly by Caddy |
| Public sharing | `/s/<random token>` links support a 4–8 digit password, 1–365 day expiry, and revocation. The token is stored as a SHA-256 index + AES-GCM ciphertext (never plaintext), and the password as a scrypt hash; 5 consecutive failures lock for 10 minutes. Revocation/expiry is checked in the database on every forward_auth call and takes effect immediately; only the preview root document counts as a visit, aggregated by Beijing-time date, with no IP or UA recorded. The UI can generate a QR code, copy the link, and show daily stats |
| Continuous iteration | Each user owns independent conversations within a project. Every conversation has its own Pi `agent_session_id` under the project workspace's `.pi-sessions/`; each prompt creates a new Run while continuing that conversation. Deriving a conversation clones the source Run's Pi context without restoring source files. When context grows too long pi auto-compacts history; the `compaction` event is shown during the run (the summary text itself is never written to events) |
| Guard extension | The worker loads `runner/resources/extensions/phalanx-guard.ts` via `pi -e`: it blocks reads/writes of `.pi-run/**` (decrypted key) and `.pi-sessions/**`, writes outside `site/` and `/tmp`, and `bash` networking / downloads / installs / `git push`; written content that looks like a key → block; tool output containing a key → redacted before being fed back; every action is recorded as a `phalanx.audit` custom entry in the session JSONL. This is one layer of defense in depth; the egress allowlist below is the network-level boundary when enabled. |
| Egress allowlist (off by default) | **Disabled by default: Agent containers can reach any external host.** When an admin enables it in Platform Settings, the worker resolves the allowlist to IPs every minute and installs iptables rules in `DOCKER-USER` that only permit DNS plus TCP 443 to those IPs from the fixed container ranges (`172.18.250.0/24` for Pi, `172.18.251.0/24` for skill imports); everything else is rejected. Built-in hosts cover all model providers, GitHub, npm and pypi; custom model `baseUrl` hosts are added automatically. Admins may add internal hosts or CIDRs, but loopback, cloud metadata (169.254.169.254) and link-local are always refused. If DNS resolution fails the previous rule set is kept rather than emptied. All IPv6 forwarding is rejected while enabled so a future `enable_ipv6` cannot silently bypass the list. Platform containers (api / worker / postgres / caddy) are outside the fixed ranges and unaffected. |
| Ingress DLP | The same rules (`dlp-rules.ts`, 8 key patterns) are used in three places: after markitdown conversion, materials are **redacted before reaching the model** (originals untouched, hit details stored in `materials.dlp_hits` and flagged in the UI); prompts containing high-risk keys → 400; the guard's write blocking and output redaction |
| Three pre-publish checks | `agent_settled{aborted:false}` ≠ success: last assistant `stopReason=error` → `failed/agent_error`; no response at all → `no_response`; `site/` content fingerprint (excluding node_modules/dist) unchanged → `no_changes`. Prevents shipping the untouched template placeholder as a successful version |
| Build gate and failure feedback | After an independent `npm run build`, `site-gate.ts` checks: no external URLs / network requests, no path routing, Chinese `lang` and copy, at least one interaction, `base:"./"` and build script untouched. On build or gate failure, structured diagnostics are fed back into the same pi session via `prompt` (after `agent_settled`, `follow_up` only queues and does not start a new run), with at most two repair rounds (3 attempts total); only then `build_failed` / `gate_failed`. During repair the run returns to `running`, and timeout/budget/cancel timers stay active throughout |
| Timeout and budget | Five gates — timeout, cancel, cost, total tokens, turns — any of which triggers an RPC `abort`. For custom endpoints, `cost` in `models.json` is 0 so the cost gate is ineffective; token and turn gates are therefore mandatory |
| Startup order | Compose: postgres `pg_isready` healthy → api (CMD migrates then listens; `/api/health` healthy means migrations are done) → worker. The worker starts only after api is healthy, and startup cleanup retries |
| Worker restart cleanup | On startup: mark non-terminal runs `failed/worker_restarted`, fail materials stuck in `converting`, delete all leftover `.pi-run/` dirs (including decrypted keys), force-remove `phalanx-run-*` orphan containers; and sweep orphan artifacts with no DB row (previews / run files / material md / ghost-project workspaces) — artifacts are written to disk before the DB, so crashes leave orphans; uploads written by api may still be in flight, so keep a 10-minute grace period |
| Personal memory | Optional, per-user long-term preferences across projects, **off by default and manual-only**. Every entry has a scope: `private` is injected only when the run owner is also the project owner; `shared` may be used in collaborative projects only after an explicit warning and confirmation. Team members never read or manage another user's memories. When disabled, the prompt explicitly forbids assuming personal preferences. |
| Project memory | Each project has a shared, toggleable long-term memory. Only manually added or member-approved entries are appended to the next run's system prompt. Agent calls `suggest_project_memory` to create pending suggestions; members can edit / accept or reject them. Disabling memory prevents both reading and updates. Sessions remain short-term execution context; memories are durable team decisions, rules and lessons. |
| Tunable concurrency and optional run limits | Concurrency, timeout and Token settings live in `platform_settings`. **Run timeout and total-Token limits are disabled by default**; admins can enable them independently in Platform Settings. Worker reads settings before scheduling, and each new run snapshots the rules at start—changes never alter an in-flight run. Cost and turn safety gates remain in place. |
| Background execution and notifications | Runs execute server-side in the worker, so **leaving the page does not interrupt them**. A persistent "N active" indicator in the top bar (`GET /api/runs/active`); when your own run finishes you get a browser notification + in-app toast, with next-step suggestions on failure |
| Iteration UX | Prompts and material selection are **kept** after submission (iteration builds on the previous version); a run record's one-click "Retry / Keep editing from here" refills the prompt and materials into the composer |
| Templates and generation wizard | Four built-in wizards (customer proposal / product intro / data report / event page) assemble audience, scenario, selling points, page structure, and style into a Chinese prompt; `buildGuidedPrompt` is shared as a pure function in `@phalanx/shared`. Projects can save up to 50 shared templates, maintained by editor+ and usable by viewers; they fill the composer and remain editable |
| Session management | After a run, Pi's `get_session_stats` records context usage, message count, and cumulative tokens/cost; the top bar shows a percentage. Manual `compact` accepts focus notes; `new_session` starts a fresh conversation and updates the conversation's Pi session ID. Operations go through a separate `session_operations` queue, strictly mutually exclusive with generation/restore; summary text never enters stats, and compaction cost is included in admin usage |
| Custom skills | There are **no built-in skills**; general generation and acceptance rules live only in `APPEND_SYSTEM.md`. Platform admins and project editors can upload `.md` / folder / `.zip`, or install from a public GitHub repository through the asynchronous worker pipeline (`skills@1.12.2` programmatic API in a hardened one-shot container, no runtime npx). Discovery lists candidates; installation records source URL / commit / path / CLI version and passes the same `validateSkillUpload` structure, size and DLP checks as file uploads. Platform skills are admin-only writes, project skills are editor+ writes; viewers are read-only. Every run rebuilds independent `/workspace/platform-skills/` and `/workspace/skills/` trees; pi loads platform before project skills |

For tables, state machine, storage layout, preview auth, and the API overview, see [docs/backend.md](docs/backend.md).

## Repository layout

```text
.
├── package.json / pnpm-workspace.yaml / pnpm-lock.yaml / tsconfig.base.json / .env.example / .dockerignore
├── docker-compose.yml                # caddy + postgres + api + worker, with health checks and startup order
├── deploy/
│   ├── Caddyfile                     # app and preview sites
│   ├── Dockerfile.api / Dockerfile.worker   # support NPM_CONFIG_REGISTRY / APT_MIRROR build-args
│   ├── smoke_runner.py               # run after building the image: hardened-container checks for pi + guard + template build + --skill loading + provider failure + markitdown + offline repository skill import + fixed-IP egress prerequisites
│   ├── hardening.json               # single source of truth for container hardening flags and runner uid/gid (read by worker / api / smoke)
│   └── backup.sh                     # pg_dump + storage/previews archive, 14-day retention
├── packages/
│   ├── shared/                       # @phalanx/shared: provider presets, run states and constants, DTOs, AES-GCM helpers (node:crypto only via the deep /crypto entry; the barrel file is imported by the browser)
│   └── db/                           # @phalanx/db: Drizzle schema, migration SQL, migration runner
│       └── migrations/              # 0000~0015: all migrations through personal memories
├── apps/
│   ├── api/                          # @phalanx/api: Fastify 5 + better-auth + zod 4
│   │   ├── src/routes/               # register / projects / credentials / materials / conversations / runs / shares / preview / admin / skills
│   │   ├── src/lib/                  # access (project roles) / platform-settings (concurrency) / preview-access (preview grants & share passwords) / provider-test / storage
│   │   ├── test/smoke.test.ts        # API smoke on a real Postgres (app.inject → routes → SQL)
│   │   └── src/scripts/create-invite.ts
│   ├── worker/                       # @phalanx/worker: queue claiming, event normalization, container orchestration, publishing
│   │   ├── src/{index,claim,executor,run-session,session,session-stats,convert,publish,rpc,events,sandbox,workspace,site-gate,housekeeping,hardening,run-limits,file-snapshots,skills,skill-import,skill-import-errors,memory,memory-prompt,egress-*,platform-settings}.ts
│   │   └── test/                    # pi-rpc.it.ts (real pi + fake provider) + fixtures/fake-provider.ts + pure-function unit tests
│   └── web/                          # @phalanx/web: React 19 + Vite 7 + Tailwind v4 + React Query
│       ├── src/pages/{Login,Register,Projects,ProjectDetail,Settings,Admin}.tsx
│       ├── src/components/           # ui/ design-system components, RunStream, ActiveRunsIndicator, ShareDialog, MaterialUploader, SkillUploader, SkillDialog, ...
│       └── src/hooks/                # use-active-runs, use-url-state
├── runner/                           # runtime image phalanx/pi-runner:local
│   ├── Dockerfile                    # node:24-slim + pi CLI + markitdown + unzip + template deps; layered, supports mirror build-args
│   ├── resources/                    # APPEND_SYSTEM.md, optional design references, guard extension + DLP rules (no built-in skills)
│   └── template/                     # Vite + React 19 + Tailwind v4 + lucide-react + recharts site template
└── docs/
    ├── assets/                       # logo.svg, logo-mark.svg
    ├── backend.md                   # backend single source of truth: tables, state machine, storage layout, run lifecycle, preview auth, API overview
    └── pi-agent/                    # Pi 1.10.0 Chinese reference (12 chapters, third-party dependency reference)

AGENTS.md                              # repository constraints and gotchas for coding agents
DESIGN.md                              # frontend design contract (colors / typography / components / page rules); read it before changing the frontend
```

## Local development

Requirements: Node.js ≥ 24, pnpm 10, Docker (the worker needs a local Docker daemon), PostgreSQL 16; `test:it` also needs pi installed locally (`~/.pi/agent/bin/pi`).

```bash
cp .env.example .env                  # fill in DATABASE_URL, BETTER_AUTH_SECRET, CREDENTIALS_ENC_KEY, etc.
pnpm install                         # pnpm-lock.yaml is committed
pnpm typecheck                       # repo-wide tsc --noEmit
pnpm db:migrate                       # apply packages/db/migrations
pnpm build:runner                     # docker build -t phalanx/pi-runner:local runner (use mirror build-args in mainland China, see Deployment)
pnpm --filter @phalanx/worker test:it   # RPC integration test with real pi + fake provider, zero tokens
pnpm --filter @phalanx/worker test:unit  # pure functions and single-source-of-truth assertions, zero dependencies
pnpm --filter @phalanx/api test          # API smoke on real Postgres (defaults to 127.0.0.1:5433/phalanx_test; override with TEST_DATABASE_URL)

pnpm --filter @phalanx/api create-invite   # generate the first admin invite link (the first user to register while SELECT users is empty becomes admin)
pnpm dev:api                          # :3000
pnpm dev:worker                       # poll material conversion + execute runs (DATA_DIR must be an absolute host path)
pnpm dev:web                          # :5173, /api proxied to :3000
```

Note when logging in during local development: better-auth validates `trustedOrigins = APP_BASE_URL`, so set `APP_BASE_URL` in `.env` to `http://localhost:5173`; `DATA_DIR` must be an absolute host path (the worker bind-mounts it when launching containers).

## Deployment

> Real server addresses, SSH aliases, and DNS records are kept only in `docs/ops.local.md` on the operator's machine (gitignored), never in the repository.

**Prerequisites**: a Linux server with docker-ce and docker compose (≥ 2 vCPU / 4 GB RAM recommended, with swap and container log rotation configured), security group allowing 80/443.

**DNS**: two A records pointing to the server's public IP — host records `app` and `preview`. Once DNS resolves, Caddy automatically obtains Let's Encrypt certificates (http-01 / tls-alpn-01). Verify:

```bash
dig +short app.xavier2book.site        # should return the server's public IP
dig +short preview.xavier2book.site
```

> The examples below use `xavier2book.site`; if you use your own domain, also update the site addresses in `deploy/Caddyfile` and `APP_BASE_URL` / `PREVIEW_BASE_URL` in `.env`.

```bash
# 1. Place the code: the conventional directory is /srv/code-phalanx (matches DATA_DIR to the host ./data path)
git clone https://github.com/xavier2code/code-phalanx.git /srv/code-phalanx
cd /srv/code-phalanx
cp .env.example .env && vim .env       # generate secrets: openssl rand -base64 32 / openssl rand -hex 32
#    (if the server's GitHub access is flaky: locally git bundle create x.bundle --all → scp → on the server git fetch <bundle> 'refs/heads/*:refs/remotes/origin/*')

# 2. Build the runtime image (pi + markitdown + template deps). Mirror build-args take ~2 min in mainland China; official sources take 6+ min (apt measured)
docker build -t phalanx/pi-runner:local \
  --build-arg APT_MIRROR=mirrors.tencentyun.com \
  --build-arg PIP_INDEX_URL=https://mirrors.tencentyun.com/pypi/simple \
  --build-arg NPM_CONFIG_REGISTRY=https://registry.npmmirror.com runner

# 3. Image smoke (recommended): validates 7 paths under the same hardening flags as the worker — offline template build, pi RPC + guard, `--skill` loading (platform + project skills), provider failure, markitdown, offline repository skill import, fixed-IP egress prerequisites
python3 deploy/smoke_runner.py

# 4. Build the frontend and place it in Caddy's /srv/web
docker run --rm -v "$PWD":/app -v pnpm-store:/root/.local/share/pnpm -w /app node:24-bookworm-slim sh -lc \
  "npm i -g pnpm@10 && pnpm install --no-frozen-lockfile && VITE_PREVIEW_BASE_URL=https://preview.xavier2book.site pnpm --filter @phalanx/web build"
mkdir -p data/web && cp -r apps/web/dist/. data/web/

# 5. Build and start api / worker. Compose defines the startup order: postgres healthy → api (migrates then listens) → worker
docker compose build --build-arg NPM_CONFIG_REGISTRY=https://registry.npmmirror.com --build-arg APT_MIRROR=mirrors.tencentyun.com
docker compose up -d
docker compose logs -f api            # look for "migrations applied" and "Server listening"
docker compose logs worker            # look for "[worker] started ... staleRuns=0 ..."

# 6. HTTPS: once DNS is live Caddy obtains certificates automatically; to retry immediately: docker compose restart caddy
curl -fsS https://app.xavier2book.site/api/health      # {"ok":true}

# 7. Generate the first admin invite (open the printed link in a browser; the first user becomes admin; invites are valid for 7 days)
docker compose exec -T api pnpm --filter @phalanx/api create-invite
#    Always pass -T in scripts: otherwise docker exec swallows the script's stdin

# 8. Backups (optional cron)
crontab -e   # 30 3 * * * /srv/code-phalanx/deploy/backup.sh >> /srv/code-phalanx/data/backup.log 2>&1
```

**Routine updates**:

```bash
cd /srv/code-phalanx && git fetch origin main && git merge --ff-only origin/main   # the server's GitHub access can be slow; if pull times out, run the two commands separately
docker compose build --build-arg NPM_CONFIG_REGISTRY=https://registry.npmmirror.com --build-arg APT_MIRROR=mirrors.tencentyun.com && docker compose up -d
# if runner/ changed, also rebuild the pi-runner image (step 2) and re-run smoke (step 3); if web changed, run the docker build from step 4, then copy to data/web/ only after /api/health is healthy (avoids 404s from a new frontend calling an old API)
# the api container runs new migrations automatically on startup — no manual db:migrate
# verify: curl -fsS https://app.xavier2book.site/api/health; new endpoints should return 401 (not 404) when logged out
```

## Common commands

| Command | What it does |
|---|---|
| `pnpm typecheck` | Repo-wide `tsc --noEmit` |
| `pnpm db:migrate` | Apply pending SQL migrations (tracked in `_migrations`) |
| `pnpm --filter @phalanx/db generate` | Generate a new migration with drizzle-kit after editing `schema.ts` |
| `pnpm build:runner` | Rebuild the runtime image `phalanx/pi-runner:local` |
| `docker compose up -d --build api worker` | Update API / worker |
| `pnpm --filter @phalanx/worker test:it` | RPC integration test with real pi + fake provider (guard, `agent_error`, auto/manual compaction, session stats and reset, streaming deltas, pi early exit, `--skill` loading). Zero tokens, no network, no Docker; needs pi installed locally (defaults to `~/.pi/agent/bin/pi`, override with `PI_BIN`) |
| `pnpm --filter @phalanx/worker test:unit` | Pure functions and single-source-of-truth assertions: byte-identical hardening flags on both sides, DLP rules, orphan artifact sweep, `RunRecorder` merging, site gate, event normalization, session stats parsing, prompt wizard, SKILL.md frontmatter parsing, multi-file skill bundle path validation, and `syncSkills` directory-tree sync |
| `pnpm --filter @phalanx/api test` | API smoke on a real Postgres: runs all migrations then exercises real routes and SQL, including template CRUD, single-file and multi-file skill uploads (folder / zip) with validation, storage, permissions and cascade delete, session operation queueing, generation/session queue mutex, and compaction cost rolled into usage |
| `python3 deploy/smoke_runner.py` | Smoke `phalanx/pi-runner:local` on the server (`RUNNER_IMAGE=` to override): offline template build, pi RPC + guard, `--skill` loading, provider failure, markitdown, offline repository skill import, fixed-IP egress prerequisites — all in hardened containers |
| `docker compose build --build-arg NPM_CONFIG_REGISTRY=https://registry.npmmirror.com --build-arg APT_MIRROR=mirrors.tencentyun.com` | Rebuild api / worker images (mirror sources in mainland China) |

## Current status

**Implemented (2026-12-23)**

- Data layer: complete DDL, Drizzle schema, migration runner and CLI; migrations through `0015_personal_memories` (workbench, profiles, repository skill imports, project / personal memories, optional run limits and egress allowlist included).
- API: health check, invite registration (first user becomes admin automatically), project CRUD and member roles (owner / editor / viewer, enforced server-side in `access.ts`), model key CRUD with default selection and connectivity test (encrypted at rest, redacted responses), online model discovery, prompt optimization (per-user toggle in account settings, daily limit, DLP-guarded, original and optimized prompts recorded), goal-driven execution (goals bound to conversations; each round is a new run; Agent self-reports status; cumulative cap 50 runs / 24h), skill self-evolution suggestions (project-level toggle, Agent-submitted skill suggestions, 30-day expiry, draft in new conversation), material upload and delete (type/size/count validation, sha256, conversion queueing), **project custom skill upload / list / view / edit / delete** (single `.md`, `.zip` package, or folder via multipart `files` + `paths`; shared `normalizeSkillBundle` path/structure validation, zip-slip / symlink / hidden-file / extension / duplicate guards, file-count and size limits, SKILL.md parsing and validation, reserved-name and DLP blocking on SKILL.md and text extra files, transactional storage into `project_skills` + `project_skill_files`, `fileCount` in list/write responses, single-skill detail with full content and attached-file manifest, online SKILL.md edit with the same validation and duplicate-name checks, cascade delete), **platform-level skills** (no built-in skills; global skills visible to all users, admin upload / repository install / edit / delete, ≤ 20), run enqueue/cancel/query, active runs across projects (`/runs/active` with queue position and ETA), SSE event stream (resumable), per-user conversations (list / create / rename / soft delete), deriving a conversation from the current conversation leaf (`POST /conversations/:conversationId/derive`, fixed source Session / Entry snapshot, Pi context clone only), run details, current workspace `source.zip` download, **share links** (random token, numeric password, expiry, revocation, daily visit stats), preview grant exchange and forward_auth, **project prompt templates and generation wizard**, **session stats and manual compact / reset**, platform concurrency setting (admin-writable, readable by any logged-in user), **project and personal memory APIs**, **personal profile and activity usage** (`GET/PATCH /api/settings/profile`: nickname 1–40 chars, bio ≤ 200 chars, plus Beijing-time stats for the past year's token breakdown and estimated cost, a zero-filled 365-day series (`daily`), daily peak, current streak, and total active days; `POST/DELETE /api/settings/avatar` and `GET /api/users/:id/avatar`: avatars ≤ 1MB, PNG / JPEG / WebP detected by magic bytes, SVG and spoofed types rejected, versioned URLs for cache busting), invite management, user management, usage stats, and server resource monitoring (admin-only, live host CPU / memory / disk / load / uptime, not persisted).
- Worker: material conversion (markitdown one-shot container + DLP redaction), queue claiming, workspace prep and template seeding, temporary agent dir, **project and platform skill sync** (`syncSkills` / `syncPlatformSkills` rebuild independent directory trees and re-check every attached path; pi loads platform → project skills via `--skill`, with first-loaded priority on name conflicts), **repository skill imports** (`skill_imports` queue, public GitHub discovery / selection / installation, pinned skills CLI, source metadata, stale-import cleanup), Pi RPC client (LF framing), event normalization and usage accumulation (thinking deltas, redacted/truncated key tool arguments, context compaction), timeout/cancel/budget aborts, three pre-publish checks, build/gate failure repair feedback, follow-up suggestion capture (`suggest_follow_ups`, DLP-filtered, last successful batch wins), independent build verification, version publishing and source packaging, **restore runs** (replay a historical version's source and publish it as a new version, roll the workspace back on failure, start a fresh session), **session and memory management** (collect stats after each run, manual compact / new_session mutually exclusive with generation; confirmed project memory and scoped personal memory injection), **tunable concurrency** (reads `platform_settings` before scheduling), startup cleanup (stale runs / materials / agent dirs / containers / orphan artifacts).
- Frontend: login/register (full-screen hero `AuthShell`), project workbench (search, filter, create, default project icon, participant count including owner, role badges), project detail (batch material upload and selection, **header dialogs for project skills (file / folder / zip / public GitHub install, edit and delete) and project memory (manual entries plus Agent suggestions)**, syntax-highlighted source preview with line numbers and lazy-loaded Prism highlighting, prompt draft, start generation, live RunStream and history replay, **follow-up suggestions** (Agent-submitted next-step prompts shown under the final reply of successful runs; one click fills the composer or continues in a derived conversation, never auto-sent), conversation list (search / new / rename / soft delete / derive), preview vs. file panel switching with categorized file tabs, current workspace source download, **share dialog (password / expiry / QR code / revoke / daily stats)**, **templates and wizard**, **session context with compact / reset**, edit / archive / member management), top-bar active runs indicator, completion notifications and avatar personal-center link, personal center (`/account`; Profile / Models & Keys / Personal Memory tabs: avatar upload / remove, nickname and bio, four activity and usage metric cards plus a daily Token heatmap (3-month default / one-year toggle, 4-level scale adaptive to the visible range, hover / tap / keyboard details); provider presets, two-step key creation: provider + key → live model discovery → model selection / save, connection test), skills (`/skills`; global skills readable by all users, admin upload / edit / delete), and admin secondary navigation (`/admin/members` for members + invites, `/admin/monitoring` for usage + server resources, `/admin/settings` for concurrency, optional run limits and egress allowlist). Prompts and materials are kept after submission; run records offer one-click "Retry / Keep editing from here".
- Runtime image: Dockerfile (pi + markitdown + unzip + template deps), minimal system prompt and optional design references (no built-in skills or mandatory color theme), guard extension, and DLP rules.
- Engineering: CI with four verification jobs (typecheck + web build / worker RPC integration + unit tests / API smoke on postgres:16 / runner image build + 8-scenario smoke), followed by automatic production deployment on main after all pass; verification jobs use no secrets and `PI_OFFLINE=1` blocks automatic network activity. `deploy/hardening.json` is the single source of hardening flags, with a unit test asserting TS and Python assemble them byte-identically.

**Status (2026-12-25)**: `pnpm typecheck` is green; API tests 28/28, worker unit tests (including follow-up suggestions and skill import error normalization), pi RPC integration tests (including manual compact / new_session, `--skill` loading, suggest_follow_ups tool), runner smoke (7 paths), and Caddyfile validation all pass in CI., worker unit tests 60, pi RPC integration tests (including manual compact / new_session and `--skill` loading), runner 8-scenario smoke, and Caddyfile validation run in CI; the custom-skills changes passed typecheck, worker unit tests, pi RPC integration tests, and API smoke locally (the Docker-based runner smoke was not run locally). Server resource monitoring passed typecheck, API tests, and a local browser UI check (5 s auto refresh, manual refresh, dark mode, narrow viewport). Project skill viewing and online editing passed typecheck, web build, API smoke tests, and a local browser UI check (header skill dialog, edit/save with list refresh, read-only viewer dialog). Multi-file skill packages (folder / `.zip` upload, storage in `project_skill_files`, attached-file manifest in the dialog, `fileCount` badge, edit preserving attached files, cascade delete) passed typecheck, web build, worker unit tests, pi RPC integration tests, API smoke tests, and a local browser UI check. Platform-level skills (frontend, admin management API, worker sync, and platform → project priority without built-in skills) passed typecheck, API smoke, worker unit tests, and real-pi skill-loading tests. The real-model generate → iterate flow has been accepted through the UI; conversation derive (Pi context clone) passed real Pi RPC integration tests and browser checks; personal memories (scope filtering, ownership isolation and shared-project privacy) passed typecheck, web build, API smoke and worker unit tests. Project cards with default icons and participant counts passed API / web typecheck, web build, and Playwright checks at desktop light / dark and 390px mobile without overflow or page errors. User profiles, avatars, and past-year activity usage stats passed typecheck, web build, API smoke tests (including format / size limits and stats isolation), and a local browser UI check; production `https://app.xavier2book.site/api/health` returns 200.

**TODO (by priority)**:

1. Per-user quotas: only global cost and turn safety gates exist today; timeout and Token limits are admin opt-in and off by default.
2. Extend material types to pptx / xlsx / images (the allowlist is hardcoded in `packages/shared/src/runs.ts`; markitdown already supports them); preview of parsed material output (redacted Markdown).
3. Per-user quotas (only global `RUN_MAX_*` today); api / worker images are ~1.2 GB and could be split into multi-stage builds; custom-model `models.json` does not set `contextWindow` (pi defaults to 128000).
4. Multi-worker lease heartbeats, SSE via `LISTEN/NOTIFY`, indexes for usage stats — when data volume warrants it.
