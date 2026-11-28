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
GHOSTCHAT_RESOURCE_CYCLES=1 pnpm exec playwright test -g 'resource control|widget mount cycles|100 scope switches|Danmaku unmounts'
GHOSTCHAT_RESOURCE_HISTORY=1 pnpm exec playwright test -g 'controlled persisted history'
GHOSTCHAT_SOAK_MINUTES=120 GHOSTCHAT_SOAK_ICE=1 GHOSTCHAT_MATRIX_NO_TRACE=1 \
  GHOSTCHAT_SOAK_LOG=.output/certification/soak-final-120.jsonl \
  pnpm exec playwright test -g 'message soak'
bash scripts/certify-turn.sh
```

Give each matrix or soak a fresh JSONL path. Levels through 33 require one saved copy per sender/receiver pair plus recovery after a signaling interruption. At 34 the test measures actual reach and asserts bounded admission. Browser processes are sampled through CDP and `ps`. If full tracing exceeds test-host resources, keep the matrix data and failure screenshots and repeat the affected level separately. Set `GHOSTCHAT_MATRIX_ICE=1` to record anonymous ICE and transport states, or `GHOSTCHAT_MATRIX_LATE_JOIN=1` at 33 to test a late arrival.

The resource suite keeps normal and forced-GC measurements separate. In the history profile, 50 and 100 exact synthetic messages must persist through a full reload. Set `GHOSTCHAT_RESOURCE_SNAPSHOT=1` with the widget cycle test for two heap snapshots. The harness keeps detached-node counts, shallow bytes and incoming edge types and discards the raw snapshot. Use `GHOSTCHAT_MATRIX_NO_TRACE=1` when collecting heap snapshots in parallel to avoid pressure on trace archives. `GHOSTCHAT_SOAK_ICE=1` adds connected peer endpoints. `GHOSTCHAT_SOAK_TRACE_TIMERS=1` records browser timer events through navigation teardown and is intended for short diagnostics. The extended GitHub workflow supports upgrade, mesh, resources and 60-, 120- or 180-minute soak. It uploads checksums and aggregate data. Manual dispatch becomes available when the workflow is registered on the default branch. Keep profiles, failure traces, credentials and TLS keys local.

The TURN harness starts loopback coturn on UDP 3479 with disposable credentials and stops it on exit. It uses Docker by default. Set `GHOSTCHAT_TURNSERVER` to a local coturn executable to run without Docker. The test requires relay-only ICE candidates and acknowledged delivery.

To probe 45 ms of delay in each direction and loss of every 13th datagram, set `GHOSTCHAT_TURN_IMPAIRMENT=1` with the exact package and a local `GHOSTCHAT_TURNSERVER`. Run the shell script once per trial, so each gets a new relay and UDP proxy. Reusing a small relay port range across Playwright repeats can leave allocations from earlier profiles alive. The probe reports cold readiness and delivery, then closes both signaling sockets once and checks recovery. The first assertion failure remains a failed trial. `GHOSTCHAT_TURN_LOSS_OFFSET` rotates the initial loss phase.

```sh
for trial in $(seq 0 9); do
  GHOSTCHAT_TURN_IMPAIRMENT=1 GHOSTCHAT_TURN_LOSS_OFFSET="$trial" \
    GHOSTCHAT_TEST_RESULTS_DIR=".output/certification/turn-$trial" bash scripts/certify-turn.sh
done
```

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

## GhostChat 0.8.0 final-polish evidence

Use a disposable browser profile and the exact unpacked package in `GHOSTCHAT_EXTENSION_DIR`. For the production bundle, set `GHOSTCHAT_FIXTURE_EXACT=1` and the existing `GHOSTCHAT_FIXTURE_TLS_CERT` / `GHOSTCHAT_FIXTURE_TLS_KEY` paths. The fixture is isolated to a non-production test port. Set `GHOSTCHAT_TEST_PORT` if running multiple suites at once.

- Native Chrome and Edge use `GHOSTCHAT_NATIVE_BROWSER=chrome` or `edge`. Set `GHOSTCHAT_CHROMIUM_PATH` if the signed Edge executable lives outside the standard install path.
- `GHOSTCHAT_POLISH_VISUAL=before` or `after` with `pnpm exec playwright test --grep 'capture matching final-polish'` captures the same scenarios at four widths under `.output/final-polish/visuals/`.
- `GHOSTCHAT_POLISH_MEASURE=1` with `pnpm exec playwright test --grep 'measure populated history'` seeds bounded synthetic history in the disposable extension’s IndexedDB and drives the installed UI. Three runs per content type and scenario are the default. Output lines prefixed `HISTORY_BENCH` contain individual timings and renderer measurements. Compare the same browser, viewport and package mode. Avoid concurrent browser test loads during scoring.
- `pnpm exec playwright test --grep 'delivery details|long history follows'` checks the actual delivery presentation, fine-pointer/touch behavior, zoom, scrolling, reply navigation, appending and lifecycle with a populated history.
- To check direct upgrade, interoperability and separation, set `GHOSTCHAT_LEGACY_ZIP` to the published 0.6.4 Chrome ZIP, `GHOSTCHAT_V2_BASELINE_ZIP` to the verified 0.7.0 Chrome candidate and `GHOSTCHAT_CANDIDATE_ZIP` to the final branch Chrome ZIP. Run `pnpm exec playwright test --grep 'exact published|exact v2 ZIPs|exact release ZIPs'`.
