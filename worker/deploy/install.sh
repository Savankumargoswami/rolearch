#!/bin/sh
# Runs on the server after deploy.sh unpacked the worker into /opt/worker/src: installs the host scripts and cron
# file, rebuilds both images, and restarts the cloud apply worker if it was running (or if CLOUD=start).
set -eu
SRC=/opt/worker/src
cp "$SRC/deploy/run-refresh.sh" /opt/worker/run-refresh.sh && chmod +x /opt/worker/run-refresh.sh
cp "$SRC/deploy/run-cloud.sh" /opt/worker/run-cloud.sh && chmod +x /opt/worker/run-cloud.sh
cp "$SRC/deploy/run-mail.sh" /opt/worker/run-mail.sh && chmod +x /opt/worker/run-mail.sh
cp "$SRC/deploy/run-background.sh" /opt/worker/run-background.sh && chmod +x /opt/worker/run-background.sh
# Auto Apply background jobs: the bundle deploy.sh built (scripts/background/build.sh) and the Node image that runs it.
if [ -f "$SRC/background/jobs.mjs" ]; then mkdir -p /opt/worker/background && cp "$SRC/background/jobs.mjs" /opt/worker/background/jobs.mjs; fi
mkdir -p /opt/worker/logs && docker pull -q node:22-alpine >/dev/null
cp "$SRC/deploy/rolearch-worker.cron" /etc/cron.d/rolearch-worker && chmod 644 /etc/cron.d/rolearch-worker
docker build -q -t rolearch-worker -f "$SRC/deploy/Dockerfile" "$SRC"
docker build -q -t rolearch-cloud -f "$SRC/deploy/Dockerfile.cloud" "$SRC"
if [ "${CLOUD:-no}" = start ] || [ -n "$(docker ps -q -f name=^rolearch-cloud$)" ]; then
  /opt/worker/run-cloud.sh
fi
# The Apply Inbox mail receiver: restarted if running, or started with MAIL=start.
if [ "${MAIL:-no}" = start ] || [ -n "$(docker ps -q -f name=^rolearch-mail$)" ]; then
  /opt/worker/run-mail.sh
fi
echo deployed
