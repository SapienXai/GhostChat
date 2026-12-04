# GhostChat 0.12.2 build instructions for Firefox review

Use Node.js 24.22.1 and pnpm 10.30.3. From this archive's root, run:

```sh
export GHOSTCHAT_SOURCE_COMMIT="$(cat GHOSTCHAT-SOURCE-COMMIT)"
pnpm install --frozen-lockfile
pnpm release:build-all
pnpm release:verify-local
```

Upload output is `.output/ghost-chat-0.12.2-firefox.zip`. The unpacked Firefox build is in `.output/firefox-mv2`. It targets Firefox 140 and later.

The Firefox manifest declares browsing activity for Website rooms, personal communications for chat, and identifying information for the display profile. To exercise optional location consent, open the GhostChat widget on a website and choose Nearby, then Near me. Coordinates are processed locally to select approximate room areas. Nearby can also be used by choosing a place manually. Additional details are in `docs/PRIVACY_SECURITY.md`.
