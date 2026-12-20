#!/bin/sh
# One refresh of every board except Workday (Workday throttles cloud servers by address, so GitHub's spread-out
# runners read those; see .github/workflows/jobs.yml, which also runs finalize after its Workday shards).
# 4 shards at a time here + 3 Workday shards on GitHub stays near the old 6 that the database handled (12 restarted it).
# Each shard starts no board after 150 minutes; boards not reached are read first next run (oldest first).
set -u
SHARDS=${SHARDS:-8}
PARALLEL=${PARALLEL:-4}
echo "refresh start $(date -u +%FT%TZ) shards=$SHARDS parallel=$PARALLEL (all job systems except Workday)"
seq 0 $((SHARDS - 1)) | xargs -P "$PARALLEL" -I{} sh -c \
  'python -m rolearch_worker run --feed - --concurrency 12 --shard {}/'"$SHARDS"' --skip-ats workday --start-minutes 150 --stop-minutes 170 > /tmp/shard-{}.log 2>&1; s=$?; cat /tmp/shard-{}.log; echo "== shard {} exit $s"'
echo "refresh end $(date -u +%FT%TZ)"
