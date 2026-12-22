#!/bin/sh
# Host-side, every 15 minutes (rolearch-worker.cron): one pass of Auto Apply's background jobs (picking, tailoring,
# filling, then the "ready to approve" alerts), bundled from the website code by scripts/background/build.sh.
# Settings: /opt/worker/background.env (never printed). It refuses to run until the keys it can't work without are there.
set -eu
ENV=/opt/worker/background.env
for k in NEXT_PUBLIC_SUPABASE_URL SUPABASE_SERVICE_ROLE_KEY ANTHROPIC_API_KEY RESEND_API_KEY STRIPE_SECRET_KEY; do
  if ! grep -q "^$k=." "$ENV" 2>/dev/null; then echo "$(date -u +%FT%TZ) skipped: $k missing in $ENV"; exit 0; fi
done
exec docker run --rm --name rolearch-background --memory 768m --cpus 1 --env-file "$ENV" \
  -v /opt/worker/background/jobs.mjs:/app/jobs.mjs:ro node:22-alpine node /app/jobs.mjs
