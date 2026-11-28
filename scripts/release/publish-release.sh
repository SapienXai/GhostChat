#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT_DIR"

VERSION="$(node -p "require('./package.json').version")"
TAG="v${VERSION}"
REPOSITORY="SapienXai/GhostChat"

if [[ "${1:-}" != "--publish" || "${2:-}" != "$TAG" ]]; then
  echo "Usage: pnpm release:publish --publish $TAG" >&2
  exit 1
fi

if [[ "$(git branch --show-current)" != "master" || -n "$(git status --porcelain)" ]]; then
  echo "Publish requires a clean master checkout." >&2
  exit 1
fi

if [[ "$(git ls-remote origin refs/heads/master | cut -f1)" != "$(git rev-parse HEAD)" ]]; then
  echo "Publish requires HEAD to match origin/master." >&2
  exit 1
fi

node -e 'if (require("./public/update.json").version !== require("./package.json").version) process.exit(1)'
pnpm release:build-all
pnpm release:verify-local
gh release create "$TAG" \
  ".output/ghost-chat-${VERSION}-chrome.zip" \
  ".output/ghost-chat-${VERSION}-edge.zip" \
  ".output/ghost-chat-${VERSION}-firefox.zip" \
  --repo "$REPOSITORY" --target "$(git rev-parse HEAD)" --generate-notes
