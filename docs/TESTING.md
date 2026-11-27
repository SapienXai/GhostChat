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
GHOSTCHAT_MEASURE=live GHOSTCHAT_NATIVE_BROWSER=chrome GHOSTCHAT_RUNTIME_ATTEST=1 \
  GHOSTCHAT_EXTENSION_DIR=.output/chrome-mv3 pnpm exec playwright test -g 'public Artico'
```

Use `GHOSTCHAT_NATIVE_BROWSER=edge` with `.output/edge-mv3` to run the same check in Microsoft Edge. Set `GHOSTCHAT_CHROMIUM_PATH` to a native browser's executable if it is installed outside its normal path. The helper uses independent disposable profiles and checks the running worker source against the package.

## Extended certification

Extract the exact release ZIP and route only the installed browser's Artico signaling address to a disposable TLS fixture. The packaged code stays identical. The certificate exception is scoped to the disposable fixture key and browser process. Run fixture modes one at a time on port 39421 or give each concurrent mode its own `GHOSTCHAT_TEST_PORT` and `GHOSTCHAT_TEST_RESULTS_DIR`.

```sh
mkdir -p .output/rc-chrome .output/rc-tls .output/certification
unzip -q .output/ghost-chat-0.7.0-chrome.zip -d .output/rc-chrome
openssl req -new -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=0.artico.dev \
  -addext subjectAltName=DNS:0.artico.dev -keyout .output/rc-tls/key.pem -out .output/rc-tls/cert.pem
export GHOSTCHAT_FIXTURE_EXACT=1 GHOSTCHAT_EXTENSION_DIR=.output/rc-chrome
export GHOSTCHAT_FIXTURE_TLS_CERT=.output/rc-tls/cert.pem GHOSTCHAT_FIXTURE_TLS_KEY=.output/rc-tls/key.pem
export GHOSTCHAT_NATIVE_BROWSER=chrome
```

```sh
GHOSTCHAT_FIREFOX_MESSAGING=1 pnpm test:firefox
GHOSTCHAT_LIFECYCLE=1 pnpm exec playwright test -g 'browser freeze|unanswered history'
GHOSTCHAT_TAB_MATRIX=1 GHOSTCHAT_NOTIFICATIONS=1 pnpm exec playwright test -g 'tab scaling|two receiving tabs'
GHOSTCHAT_PARITY=1 pnpm exec playwright test -g 'exact widget|away presence'
GHOSTCHAT_PEER_LEVELS=2,5,32,33,34 GHOSTCHAT_MATRIX_NO_TRACE=1 \
  GHOSTCHAT_MATRIX_LOG=.output/certification/mesh-capacity.jsonl \
  pnpm exec playwright test -g 'independent participant profiles'
GHOSTCHAT_PEER_LEVELS=10,20 GHOSTCHAT_MATRIX_NO_TRACE=1 \
  GHOSTCHAT_MATRIX_LOG=.output/certification/mesh-repeat.jsonl \
  pnpm exec playwright test -g 'independent participant profiles' --repeat-each=3
GHOSTCHAT_SOAK_MINUTES=60 GHOSTCHAT_SOAK_LOG=.output/certification/soak-final.jsonl \
  pnpm exec playwright test -g 'message soak'
bash scripts/certify-turn.sh
```

Give each matrix or soak a fresh JSONL path. Levels through 33 require one saved copy per sender/receiver pair plus recovery after a signaling interruption. At 34 the test measures actual reach and asserts bounded admission. Browser processes are sampled through CDP and `ps`. If full tracing exceeds test-host resources, keep the matrix data and failure screenshots and repeat the affected level separately. Set `GHOSTCHAT_MATRIX_ICE=1` to record anonymous ICE and transport states, or `GHOSTCHAT_MATRIX_LATE_JOIN=1` at 33 to test a late arrival. For diagnostic soak runs, `GHOSTCHAT_SOAK_ICE=1` adds connected peer endpoints and `GHOSTCHAT_SOAK_TRACE_TIMERS=1` traces browser timer events through navigation teardown. The extended GitHub workflow supports upgrade, mesh and soak and uploads checksums and aggregate data. Manual dispatch becomes available when the workflow is registered on the default branch. Keep profiles, failure traces, credentials and TLS keys local.

The TURN harness starts loopback coturn on UDP 3479 with disposable credentials and stops it on exit. It uses Docker by default. Set `GHOSTCHAT_TURNSERVER` to a local coturn executable to run without Docker. The test requires relay-only ICE candidates and acknowledged delivery.

Download the published 0.6.4 ZIP into an isolated path. The upgrade test keeps the same unpacked installation path and browser data directory across package replacement and restart. The mixed-protocol test runs both exact packages in independent clean profiles. Use production-signaling packages for both.

```sh
gh release download v0.6.4 --repo SapienXai/GhostChat --pattern '*chrome.zip' --dir .output/certification
GHOSTCHAT_MEASURE=live GHOSTCHAT_NATIVE_BROWSER=chrome \
  GHOSTCHAT_LEGACY_ZIP=.output/certification/ghost-chat-0.6.4-chrome.zip \
  GHOSTCHAT_CANDIDATE_ZIP=.output/ghost-chat-0.7.0-chrome.zip \
  pnpm exec playwright test -g 'exact (published|release ZIPs)' --repeat-each=3
```

With the fixture variables above the test uses the same loopback TLS signaling for both exact ZIPs. Unset the fixture variables to use public Artico. Set `GHOSTCHAT_KEEP_UPGRADE_PROFILES=1` to retain isolated synthetic upgrade profiles and print their path for inspection. Record physical network, sleep, notification and store-update acceptance separately.

## Install the candidate manually

| Browser | Unpacked path                       | How to install                                                  |
| ------- | ----------------------------------- | --------------------------------------------------------------- |
| Chrome  | `.output/chrome-mv3`                | `chrome://extensions` → Developer mode → Load unpacked          |
| Edge    | `.output/edge-mv3`                  | `edge://extensions` → Developer mode → Load unpacked            |
| Firefox | `.output/firefox-mv2/manifest.json` | `about:debugging#/runtime/this-firefox` → Load Temporary Add-on |

1. Use independent profiles on the same HTTPS domain. Send in both directions, react, reply, mention and attach an image. After refreshing, check for one copy of each message and note the displayed delivery state.
2. Open different HTTPS domains and verify Local separation. Send explicitly in Global. Enable the Global-sharing option in one profile and confirm its next local send also appears in Global with only site origin.
3. Move one profile between networks, sleep and wake, close tabs and restore the browser. Confirm reconnect and verify background notifications with an unfocused browser window.
4. In a disposable profile, install 0.6.4 first, create chat history and settings, then upgrade using the same extension ID. Visit the source origin and verify the historical messages, profile and widget position.
5. Check a narrow viewport, a page with strong site CSS, SPA navigation and fullscreen. The risk panel should remain readable whether or not a wallet provider is present.
