#!/bin/sh
# Sends the committed worker (HEAD, plus extension/fill.js for the cloud apply worker, plus the Auto Apply background
# jobs bundle) to the DigitalOcean server and rebuilds the images (deploy/install.sh on the server). Run from the repo root.
# The cloud apply worker (rolearch-cloud) is restarted only if it is already running, or when run as CLOUD=start;
# the Apply Inbox mail receiver (rolearch-mail) likewise, or with MAIL=start.
# Secrets live only in /opt/worker/.env on the server (created once, never printed).
set -eu
HOST=${HOST:-root@138.197.135.72}
KEY=${KEY:-$HOME/.ssh/rolearch_do}
CLOUD=${CLOUD:-no}
MAIL=${MAIL:-no}
git archive --format=tar HEAD worker extension/fill.js | ssh -i "$KEY" "$HOST" "rm -rf /opt/worker/src && mkdir -p /opt/worker/src && tar -x -C /opt/worker/src --strip-components=1"
# Auto Apply background jobs: bundle the website code they use (not kept in git) and send it alongside.
sh scripts/background/build.sh
ssh -i "$KEY" "$HOST" "mkdir -p /opt/worker/src/background" && scp -q -i "$KEY" worker/background/jobs.mjs "$HOST:/opt/worker/src/background/jobs.mjs"
ssh -i "$KEY" "$HOST" "CLOUD=$CLOUD MAIL=$MAIL sh /opt/worker/src/deploy/install.sh"
