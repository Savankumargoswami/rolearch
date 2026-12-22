#!/bin/sh
# Host-side: (re)start the Apply Inbox mail receiver (rolearch_worker/mail_receiver.py) from the job worker image.
# It listens on port 2525 inside the container as an unprivileged user; the host's port 25 is mapped to it.
# Stop it with: docker rm -f rolearch-mail
docker rm -f rolearch-mail >/dev/null 2>&1 || true
exec docker run -d --name rolearch-mail --restart unless-stopped --memory 256m --cpus 0.5 --user 65534:65534 \
  --log-opt max-size=20m --log-opt max-file=3 -p 25:2525 \
  --env-file /opt/worker/.env -e PORT=2525 -e MAIL_DOMAIN=apply.rolearch.com -e MAIL_HOSTNAME=inbound.rolearch.com \
  rolearch-worker python -m rolearch_worker.mail_receiver
