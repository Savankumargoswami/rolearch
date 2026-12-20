#!/bin/sh
# Sends the committed worker (HEAD) to the DigitalOcean server and rebuilds the image. Run from the repo root.
# Secrets live only in /opt/worker/.env on the server (created once, never printed).
set -eu
HOST=${HOST:-root@138.197.135.72}
KEY=${KEY:-$HOME/.ssh/rolearch_do}
git archive --format=tar HEAD worker | ssh -i "$KEY" "$HOST" '
  set -e
  rm -rf /opt/worker/src && mkdir -p /opt/worker/src && tar -x -C /opt/worker/src --strip-components=1
  cp /opt/worker/src/deploy/run-refresh.sh /opt/worker/run-refresh.sh && chmod +x /opt/worker/run-refresh.sh
  cp /opt/worker/src/deploy/rolearch-worker.cron /etc/cron.d/rolearch-worker && chmod 644 /etc/cron.d/rolearch-worker
  docker build -q -t rolearch-worker -f /opt/worker/src/deploy/Dockerfile /opt/worker/src
  echo deployed'
