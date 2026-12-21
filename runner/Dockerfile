# 运行镜像：Pi CLI + markitdown + 预装依赖的站点模板
FROM node:24-bookworm-slim

RUN apt-get update \
	&& apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
	&& rm -rf /var/lib/apt/lists/* \
	&& python3 -m venv /opt/markitdown \
	&& /opt/markitdown/bin/pip install --no-cache-dir "markitdown[pdf,docx]" \
	&& ln -s /opt/markitdown/bin/markitdown /usr/local/bin/markitdown \
	&& npm install -g @earendil-works/pi-coding-agent@1.10.0 \
	&& npm cache clean --force

# 站点模板：镜像构建时就把 node_modules 装好，运行时容器无外网也能构建
COPY template /opt/site-template
RUN cd /opt/site-template && npm install --no-audit --no-fund && npm cache clean --force

# APPEND_SYSTEM.md 与 skills，由 worker 拷进每次运行的 agent 目录
COPY resources /opt/pi-resources

# uid 1000 与 worker 里的 RUNNER_UID 保持一致
RUN useradd -m -u 1000 runner && mkdir -p /workspace && chown runner:runner /workspace

USER runner
WORKDIR /workspace
CMD ["sleep", "infinity"]
