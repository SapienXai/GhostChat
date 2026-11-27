#!/usr/bin/env bash
set -euo pipefail

WXT_GHOSTCHAT_SIGNALING_URL=http://127.0.0.1:39421 GHOSTCHAT_OUTPUT_DIR=.output/e2e pnpm exec wxt build -b chrome
pnpm exec playwright test "$@"
