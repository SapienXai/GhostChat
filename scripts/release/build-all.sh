#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.."; pwd)"
cd "$ROOT_DIR"

for browser in chrome edge firefox; do
  pnpm exec wxt build -b "$browser"
done

node scripts/release/package.mjs
