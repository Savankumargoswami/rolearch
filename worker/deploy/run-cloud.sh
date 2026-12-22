#!/bin/sh
# Host-side: (re)start the cloud apply workers: one container, CLOUD_WORKERS browsers (3), about 700 MB each. Capped so
# the job refresh and the skill tests keep room.
# Stop it with: docker rm -f rolearch-cloud
docker rm -f rolearch-cloud >/dev/null 2>&1 || true
exec docker run -d --name rolearch-cloud --restart unless-stopped --init --memory 2500m --cpus 2 --shm-size 1g \
  --log-opt max-size=20m --log-opt max-file=3 \
  --env-file /opt/worker/.env -e SITE_URL=https://www.rolearch.com -e CLOUD_WORKERS="${CLOUD_WORKERS:-3}" rolearch-cloud
