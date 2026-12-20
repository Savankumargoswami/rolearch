#!/bin/sh
# Host-side entry point (cron). Skips if a refresh is still running; caps the container so the skill tests keep room.
mkdir -p /opt/worker/logs
LOG=/opt/worker/logs/refresh-$(date -u +%Y%m%d-%H%M).log
exec /usr/bin/flock -n /opt/worker/refresh.lock \
  docker run --rm --name rolearch-refresh --memory 5g --cpus 3 --env-file /opt/worker/.env \
  -e SITE_URL=https://www.rolearch.com rolearch-worker > "$LOG" 2>&1
