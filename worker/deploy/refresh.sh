#!/bin/sh
# One full refresh, the same work the GitHub "Refresh jobs" workflow did: every shard, then finalize.
# 6 shards at a time keeps the database under its memory limit (12 restarted it on 17 Nov 2026).
# Each shard starts no board after 85 minutes, so a full run fits inside the 8 hours between runs.
set -u
SHARDS=${SHARDS:-24}
PARALLEL=${PARALLEL:-6}
echo "refresh start $(date -u +%FT%TZ) shards=$SHARDS parallel=$PARALLEL"
seq 0 $((SHARDS - 1)) | xargs -P "$PARALLEL" -I{} sh -c \
  'python -m rolearch_worker run --feed - --concurrency 12 --shard {}/'"$SHARDS"' --start-minutes 85 --stop-minutes 100 --workday-boards 3 > /tmp/shard-{}.log 2>&1; s=$?; echo "shard {} exit $s: $(tail -n 1 /tmp/shard-{}.log)"; cat /tmp/shard-{}.log >&2'
echo "shards done $(date -u +%FT%TZ)"
python -m rolearch_worker finalize
echo "refresh end $(date -u +%FT%TZ) finalize exit $?"
