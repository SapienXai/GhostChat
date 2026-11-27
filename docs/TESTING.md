# Testing

Use Node and pnpm from `.nvmrc` and `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm check
pnpm test
pnpm audit --prod --audit-level high
pnpm audit --audit-level critical
pnpm exec playwright install chromium firefox
pnpm release:build-all
pnpm release:verify-local
pnpm test:e2e
pnpm test:firefox
```

Chromium tests launch separate temporary profiles and a loopback Socket.IO signaling fixture. Messaging uses Chromium's real WebRTC data channels. The fixture only replaces signaling. The Firefox test temporarily installs the exact ZIP in a new Firefox profile. To verify a fresh release-package Chromium build against the production signaling configuration:

```sh
GHOSTCHAT_MEASURE=live GHOSTCHAT_EXTENSION_DIR=.output/chrome-mv3 pnpm exec playwright test -g 'public Artico'
```

## Install the candidate manually

| Browser | Unpacked path | How to install |
| --- | --- | --- |
| Chrome | `.output/chrome-mv3` | `chrome://extensions` → Developer mode → Load unpacked |
| Edge | `.output/edge-mv3` | `edge://extensions` → Developer mode → Load unpacked |
| Firefox | `.output/firefox-mv2/manifest.json` | `about:debugging#/runtime/this-firefox` → Load Temporary Add-on |

1. Use independent profiles on the same HTTPS domain. Send in both directions, react, reply, mention and attach an image. After refreshing, check for one copy of each message and note the displayed delivery state.
2. Open different HTTPS domains and verify Local separation. Send explicitly in Global. Enable the Global-sharing option in one profile and confirm its next local send also appears in Global with only site origin.
3. Move one profile between networks, sleep and wake, close tabs and restore the browser. Confirm reconnect and verify background notifications with an unfocused browser window.
4. In a disposable profile, install 0.6.4 first, create chat history and settings, then upgrade using the same extension ID. Visit the source origin and verify the historical messages, profile and widget position.
5. Check a narrow viewport, a page with strong site CSS, SPA navigation and fullscreen. The risk panel should remain readable whether or not a wallet provider is present.
