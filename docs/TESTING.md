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

Set `GHOSTCHAT_NATIVE_BROWSER=chrome` for the installed Google Chrome channel. The helper loads the unpacked release through Chrome DevTools in disposable profiles. Use the exact Edge ZIP in Microsoft Edge for native Edge acceptance.

## Extended certification

Build the release and run `pnpm test:e2e` once to create the default controlled Chromium build. Run fixture modes one at a time on port 39421 or build with a distinct `WXT_GHOSTCHAT_SIGNALING_URL` and set `GHOSTCHAT_TEST_PORT` plus `GHOSTCHAT_EXTENSION_DIR` to match.

```sh
GHOSTCHAT_FIREFOX_MESSAGING=1 pnpm test:firefox
GHOSTCHAT_LIFECYCLE=1 pnpm exec playwright test -g 'browser freeze'
GHOSTCHAT_TAB_MATRIX=1 pnpm exec playwright test -g 'tab scaling'
GHOSTCHAT_NOTIFICATIONS=1 pnpm exec playwright test -g 'two receiving tabs'
GHOSTCHAT_PEER_LEVELS=2,5,10,20 pnpm exec playwright test -g 'independent participant profiles'
mkdir -p .output/certification
GHOSTCHAT_SOAK_MINUTES=30 pnpm exec playwright test -g 'message soak'
bash scripts/certify-turn.sh
```

The soak writes JSONL to `.output/certification/soak.jsonl`. Use `GHOSTCHAT_SOAK_LOG` for a fresh path per run. The TURN harness starts loopback coturn on UDP 3479 with disposable credentials and stops the test process on exit. It uses Docker by default. Set `GHOSTCHAT_TURNSERVER` to the path of a local coturn executable to run without Docker. The test inspects ICE candidate types advertised to the fixture and requires relay-only candidates and acknowledged delivery.

Download the published 0.6.4 ZIP into an isolated path. The upgrade test keeps the same unpacked installation path and browser data directory across package replacement and restart. The mixed-protocol test runs both exact packages in independent clean profiles. Use production-signaling packages for both.

```sh
gh release download v0.6.4 --repo SapienXai/GhostChat --pattern '*chrome.zip' --dir .output/certification
GHOSTCHAT_MEASURE=live GHOSTCHAT_NATIVE_BROWSER=chrome \
  GHOSTCHAT_LEGACY_ZIP=.output/certification/ghost-chat-0.6.4-chrome.zip \
  GHOSTCHAT_CANDIDATE_ZIP=.output/ghost-chat-0.7.0-chrome.zip \
  pnpm exec playwright test -g 'exact (published|release ZIPs)'
```

Set `GHOSTCHAT_TEST_RESULTS_DIR` to keep logs, traces and failure screenshots for independent runs. Controlled freeze, local relay, and public signaling on a single host each cover a different boundary. Record physical network, sleep, notification and store-update acceptance separately.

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
