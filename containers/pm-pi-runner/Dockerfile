# PM Cloud-Hosted pi Runner (lightweight container image for PM zero-install workspace)
# Version pins come from third-party/upstream.lock.json
FROM node:24-slim

WORKDIR /opt/pm-runner
ENV NODE_ENV=production \
    PI_WEB_DATA_DIR=/var/lib/pi-runner

RUN mkdir -p /var/lib/pi-runner /workspace

# TODO(phase-1): install pinned pi-agent, pi-web-platform artifact, and @pi-platform/pi-bridge
EXPOSE 8090
CMD ["node", "-e", "console.log('pm-pi-runner placeholder container ready')"]
