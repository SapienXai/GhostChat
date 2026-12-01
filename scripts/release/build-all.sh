#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.."; pwd)"
cd "$ROOT_DIR"

# Local test endpoints must never enter distribution ZIPs.
unset WXT_GHOSTCHAT_SIGNALING_URL GHOSTCHAT_OUTPUT_DIR

for browser in chrome edge firefox; do
  pnpm exec wxt build -b "$browser"
done

node scripts/release/package.mjs
