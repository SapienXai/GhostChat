# GhostChat Agent Guide

## Release authority

Build and verify candidates locally with `pnpm release:build-all` and `pnpm release:verify-local`. A build request alone authorizes packaging. Obtain explicit approval for a master merge, GitHub production release or store submission. Follow [the release checklist](docs/RELEASE_CHECKLIST.md) when publishing is authorized.

## Update metadata contract

Set `public/update.json` to the latest published release. Include `version`, `downloadUrl` (Chrome), `downloads.chrome`, `downloads.edge`, `downloads.firefox` and `notesUrl`. Candidate package version can be ahead of public metadata. Production tags use `v<version>`; ZIPs are `.output/ghost-chat-<version>-<browser>.zip`.
