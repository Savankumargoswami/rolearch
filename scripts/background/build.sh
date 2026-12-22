#!/bin/sh
# Bundles scripts/background/jobs.ts and the website code it uses into one file for the DigitalOcean server.
# Run from the repo root: sh scripts/background/build.sh  (writes worker/background/jobs.mjs)
set -eu
mkdir -p worker/background
npx --yes esbuild@0.25.0 scripts/background/jobs.ts --bundle --platform=node --target=node22 --format=esm \
  --outfile=worker/background/jobs.mjs --tsconfig=tsconfig.json --log-level=warning --legal-comments=none \
  --alias:server-only=./scripts/background/shims/empty.js \
  --alias:next/cache=./scripts/background/shims/next-cache.js \
  --alias:next/headers=./scripts/background/shims/next-headers.js \
  --banner:js="import { createRequire as __cr } from 'module'; import { fileURLToPath as __fu } from 'url'; import { dirname as __dn } from 'path'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __dn(__filename);"
