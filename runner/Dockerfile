# 运行镜像：Pi CLI + markitdown + 预装依赖的站点模板
FROM node:24-bookworm-slim

# 国内构建可选镜像加速（腾讯云内网源）；不传则走官方源。示例：
#   docker build -t phalanx/pi-runner:local \
#     --build-arg APT_MIRROR=mirrors.tencentyun.com \
#     --build-arg PIP_INDEX_URL=https://mirrors.tencentyun.com/pypi/simple \
#     --build-arg NPM_CONFIG_REGISTRY=https://registry.npmmirror.com runner
# PIP_INDEX_URL / NPM_CONFIG_REGISTRY 是 pip / npm 原生识别的环境变量，ARG 在 RUN 内即为环境变量，
# 不会写进镜像配置；APT 源需要改文件。apt / pip / npm 各自成层，失败或换版本只需重跑那一层。
ARG APT_MIRROR=
ARG PIP_INDEX_URL=
ARG NPM_CONFIG_REGISTRY=

# git：技能仓库导入容器里 skills CLI 的 git clone（HTTP/1.1 由 worker 经 GIT_CONFIG_* 注入）。
# unzip 已随「从历史版本继续」的 restore 路径一起移除，全库无其他使用。
RUN if [ -n "$APT_MIRROR" ]; then sed -i "s|deb.debian.org|$APT_MIRROR|g" /etc/apt/sources.list.d/debian.sources; fi \
	&& apt-get update \
	&& apt-get install -y --no-install-recommends python3 python3-venv ca-certificates git \
	&& rm -rf /var/lib/apt/lists/*

RUN python3 -m venv /opt/markitdown \
	&& /opt/markitdown/bin/pip install --no-cache-dir "markitdown[pdf,docx]" \
	&& ln -s /opt/markitdown/bin/markitdown /usr/local/bin/markitdown

RUN npm install -g @earendil-works/pi-coding-agent@1.10.0 \
	&& npm cache clean --force

# 平台依赖申请 MCP：固定官方 SDK；进程只接收结构化申请，不提供网络或安装能力。
COPY resources/dependency-mcp.mjs /opt/dependency-mcp/server.mjs
RUN cd /opt/dependency-mcp \
	&& npm init -y >/dev/null \
	&& npm install --omit=dev --ignore-scripts --no-audit --no-fund @modelcontextprotocol/sdk@1.32.3 zod@4.0.0 \
	&& npm cache clean --force

# 技能仓库导入：固定 CLI 版本，运行时不执行 npx 下载，避免上游变化影响可复现性
COPY resources/skill-import.mjs /opt/skills-cli/import.mjs
# 这两个包版本在国内镜像可能尚未同步；固定版本只从官方 npm 源安装，其余依赖仍走镜像源
RUN cd /opt/skills-cli \
	&& npm init -y >/dev/null \
	&& npm install --omit=dev --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org skills@1.12.2 \
	&& npm cache clean --force

# 站点模板：镜像构建时就把 node_modules 装好，运行时容器无外网也能构建。
# package-lock 必须写官方 npm 地址，不能把构建时的国内镜像源地址带进每个项目。
COPY template /opt/site-template
COPY normalize-template-lock.mjs /tmp/normalize-template-lock.mjs
RUN cd /opt/site-template \
	&& npm install --no-audit --no-fund \
	&& node /tmp/normalize-template-lock.mjs package-lock.json \
	&& npm cache clean --force \
	&& rm -f /tmp/normalize-template-lock.mjs

# APPEND_SYSTEM.md 与 skills / 守卫扩展，由 worker 引用（-e）或拷进每次运行的 agent 目录
COPY resources /opt/pi-resources

# 基础镜像 node:24-bookworm-slim 已自带 uid 1000 的 node 用户，直接复用；与 worker 里的 RUNNER_UID 保持一致
RUN mkdir -p /workspace && chown node:node /workspace

USER node
WORKDIR /workspace
CMD ["sleep", "infinity"]
