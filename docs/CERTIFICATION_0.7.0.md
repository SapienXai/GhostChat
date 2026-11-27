# GhostChat 0.7.0 certification

**Decision on 2026-11-27. Production NO-GO.** Engineering checks pass for small-room messaging and the browser packages. Exact legacy-history migration and full-mesh readiness failed. The candidate is available for targeted owner acceptance in disposable profiles.

| Decision | Result |
| --- | --- |
| Engineering readiness | Ready for continued development and small-room testing. The 10- and 20-profile full-mesh failures and the same-ID upgrade failure block an engineering release sign-off. |
| Owner acceptance readiness | The exact packages are ready for the checks below. Preserve the disposable upgrade profiles for investigation and rollback. |
| Production release readiness | **NO-GO**. Upgrade, scalability, physical network and OS lifecycle acceptance, native Edge and the remaining parity checks are open. |

## Revisions and evidence

The reviewed baseline is `30f8c6cd0dea09b987e801d1bbce928d072d4c3a`. The candidate runtime and build inputs are at `48dbe9383b663dd67d65a017a10961fb1d254e65`. Local evidence is in `.output/certification/` and the commands are in [TESTING.md](./TESTING.md). Test logs use disposable profiles and synthetic sites.

- **B** is the baseline rebuilt and tested on the same macOS host. `baseline.log`, `baseline-live.log` and `baseline-audit.json` contain the results. [CI 46034712903](https://github.com/SapienXai/GhostChat/actions/runs/46034712903) failed while treating Local readiness as proof for Global. The next run corrected that wait and [CI 46035276053](https://github.com/SapienXai/GhostChat/actions/runs/46035276053) failed because the upload omitted the hidden `.output` directory. [CI 46035822919](https://github.com/SapienXai/GhostChat/actions/runs/46035822919) passed with scope-specific peer readiness and the corrected artifact upload.
- **C** is the candidate runtime on macOS 27.0.1, Node 24.22.1, pnpm 10.30.3 and Playwright 1.65.1. Fixture runs use Playwright Chromium with loopback Socket.IO and actual WebRTC. Native Chrome 158.0.8127.38 uses the production signaling configuration. Firefox 159.0 is the Playwright Gecko binary with the exact ZIP loaded temporarily via its remote agent.
- **R** is the intermediate runtime at `8ae3568b5209f0387f8964e46110ae1547b2e5f5` used in the full-mesh, tab and freeze runs. It preceded the notification callback and Artico TURN forwarding fixes. Those fixes do not change the default STUN servers.
- **P** is the pre-final soak fixture snapshot. It includes bounded room recovery, the Artico patch and storage retry and reaction merge. The final notification and history response adjustments landed afterward. The soak content script has SHA-256 `7f174a159e64370b893973975780c261566427f7ff392ae60d034bfb33e36c06`.
- **H** is the branch's GitHub Actions workflow on Ubuntu. The first hardening [run passed](https://github.com/SapienXai/GhostChat/actions/runs/46044283849) at `5945c6d198fc81a072f4a12c3d188776044f8788`. See the [branch workflow](https://github.com/SapienXai/GhostChat/actions/workflows/ci.yml?query=branch%3Acodex%2Fghostchat-0.7.0-foundation-stability) for the final pushed revision. The published release remains [0.6.4](https://github.com/SapienXai/GhostChat/releases/tag/v0.6.4).

## Hardening iterations

| Work | Finding, change and verification |
| --- | --- |
| Baseline | Rebuilt the pinned candidate and reran CI-equivalent local checks. Confirmed the two CI failures above and reran the public Artico test. |
| Network and delivery, `d300917` | A room could depend on a fresh signaling event to recover and unfinished sessions could retain slots. Added scoped reopen, expiration, ICE sequencing and ACK tests. |
| Storage, `bdc78c1` | Transient reads looked like absence and snapshot writes could replace recent reactions. Added retry, transactional deltas and stale-write regression checks. |
| Runtime and tooling, `8ae3568` | Improved notification dedup, reaction operation handling, status feedback and bounded history order. Added runtime-only TURN validation, cap tests and compatible dependency overrides. |
| Certification tooling, `5945c6d` | Added native-browser, exact-upgrade, load and lifecycle harnesses, stronger privacy assertions and CI failure diagnostics. |
| Browser callback and relay, `16bc9b4`, `48dbe93` | Used the common callback notification API and corrected Artico's forwarding of its RTC configuration into rooms. Registered one Chromium notification per received message and verified relay-only delivery with coturn. |

## Certification gates

| Gate | Result | Command and evidence | Scope and limitations |
| --- | --- | --- | --- |
| G01 Frozen install, lint and TypeScript | PASS | B, C. `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm check` | Pinned Node and pnpm. |
| G02 Unit and integration | PASS | B 11, C 17 with `pnpm test` | Node, mocked transport and fake IndexedDB for transactional tests. |
| G03 Real two-profile WebRTC | PASS | B, C. `pnpm test:e2e`, `final-fixture.log` | 100 unique messages in both independent Chromium profiles with controlled signaling. Same physical host. |
| G04 Public Artico | PASS | B, C. Public Artico command and `native-chrome-final.log` | Exact release config, two disposable profiles, one exchange and ACK. Same physical host. |
| G05 Local and Global isolation | PASS | B, C. `pnpm test:e2e` | Different Local rooms stay separate. Explicit Global crosses domains. |
| G06 Reconnect and lifecycle recovery | PASS | C. `pnpm test`, `pnpm test:e2e`. R. `GHOSTCHAT_LIFECYCLE=1` and `lifecycle-final.log` | Room open/close and retry cancellation have unit coverage. Two socket interruptions, Chromium freeze/resume and extension worker stop tested. |
| G07 Cross-network connectivity | BLOCKED | Manual acceptance cases 2 and 3 | Requires independent internet paths, restrictive NAT or UDP rules, hotspot and physical network switching. IPv6, loss and delay coverage remain open. |
| G08 TURN and controlled relay | PASS | C. `pnpm test`, `GHOSTCHAT_TURNSERVER=… bash scripts/certify-turn.sh`, `relay-native.log` | Isolated coturn 4.19.2 and two Chromium profiles advertised only relay ICE candidates and exchanged one acknowledged message. The Docker path was unavailable and physical restrictive-NAT tests are open. |
| G09 Multi-peer scalability | FAIL | R. `GHOSTCHAT_PEER_LEVELS=2,5,10,20`, `peers-final.log`. C. `pnpm test` for the cap | 2 and 5 profiles met all-peer readiness. One sender reached all 9 and 19 receivers at the larger sizes, while all-profile readiness missed its deadline. 32/33+ browser-profile behavior remains open. |
| G10 Multi-tab resources | BLOCKED | R. `GHOSTCHAT_TAB_MATRIX=1`, `tabs-final.log`. C. `GHOSTCHAT_NOTIFICATIONS=1`, `notification-final.log` | 1/5/10/20 tabs across 3 origins passed open/close and same-profile presence checks. One socket per tab remains in either state. Chromium registered one alert per message across two receiving tabs. Multi-window and OS notification acceptance is open. |
| G11 Delivery and history integrity | PASS | C. `pnpm test`, `pnpm test:e2e` | Lost, late and duplicate ACKs, repeated packets, room switches, retained history and reconnect. An ACK is peer application acceptance. Browser close during an in-flight send and complete older history reconciliation remain unverified. |
| G12 Exact 0.6.4 upgrade | FAIL | C. Exact ZIP command, `upgrade-final.log` and Playwright trace | Actual 0.6.4 messages created durable legacy history on two origins. Same ID and sync profile survived package replacement. First source origin retained legacy records, while the v2 history request received no background response. Migration, second-origin import, new reactions and upgrade restart remain unverified. |
| G13 Storage concurrency and failure recovery | PASS | C. `pnpm test`, `pnpm test:e2e`, controlled lifecycle run R | Origin separation, idempotent synthetic migration, reaction deltas, retry retaining history and a worker restart. Quota, interrupted real migration and growth across many origins remain open. |
| G14 Chrome native runtime | PASS | C. `GHOSTCHAT_NATIVE_BROWSER=chrome` public Artico command | Installed Google Chrome, clean profiles and release output. Legacy upgrade has its own failed gate. |
| G15 Edge native runtime | BLOCKED | C. `pnpm release:verify-local`. Manual acceptance case 1 | The native installer download did not complete. The unpacked package and MV3 manifest passed static verification. |
| G16 Firefox runtime messaging | PASS | C. `GHOSTCHAT_FIREFOX_MESSAGING=1 pnpm test:firefox`, `firefox-final.log` | Exact temporary add-on, first setup, risk control, Local, Global, ACK, simulation labels, reload history and rejoin. Notifications and Firefox store update remain open. |
| G17 Browser and OS lifecycle | BLOCKED | R. `GHOSTCHAT_LIFECYCLE=1`, `lifecycle-final.log`. Manual acceptance case 3 | CDP freeze/resume and service worker stop passed. Physical sleep/wake, BFCache, background throttling and full browser restart acceptance remain open. |
| G18 Long-running stability | BLOCKED | P. `GHOSTCHAT_SOAK_MINUTES=30`, `soak.jsonl`, `soak.log` | 1,800,002 ms and 60 successful cycles. 60-minute, multi-hour, per-process metrics and exact final ZIP soak remain unverified. |
| G19 Privacy and security | PASS | C. `pnpm test`, `pnpm test:e2e` | Schema, origin normalization, opt-in behavior, Markdown and avatar URL rules, session cap and sender binding. Raw outbound packet capture for every packet type, wallet combinations and abuse across many physical clients remain open. |
| G20 Complete feature parity | BLOCKED | B, C. Suite and [feature matrix](#feature-parity) | Interactive cases await owner acceptance. |
| G21 Simulated bots and AI | PASS | C. `pnpm test`, `pnpm test:e2e`, Firefox messaging mode | Deterministic fixtures, separate bot and AI presentation in both Chromium scopes, and Firefox presentation. |
| G22 Dependency security | PASS | B, C. `pnpm audit --prod --audit-level high`, `pnpm audit --audit-level critical` | Zero production findings and zero full-graph critical findings. 61 high development findings remain triaged in [the dependency report](./DEPENDENCY_SECURITY_0.7.0.md). |
| G23 Artifact integrity | PASS | C. `pnpm release:build-all`, `pnpm release:verify-local`, `final-checksums.log` | Artifact content, manifests, update metadata and ZIP hashes below. |
| G24 GitHub CI | PASS | H. `gh run list --workflow ci.yml --branch codex/ghostchat-0.7.0-foundation-stability`, then `gh run view <run-id>` | Hosted runs cover the default local suite and three ZIPs. Extended and physical checks live outside the hosted workflow. |
| G25 Protocol transition and rollout | FAIL | C. Exact ZIPs mixed-mode test passed. [Rollout and rollback plan](./PROTOCOL_TRANSITION.md) | 0.6.4↔0.6.4 and 0.7.0↔0.7.0 worked in their own tests. Mixed rooms are isolated. The failed same-ID upgrade holds rollout. |

## Comparison

| Measure | Baseline `30f8c6c` | Candidate runtime |
| --- | ---: | ---: |
| Chromium content script | 2,024,187 bytes | 2,029,554 bytes (+0.27%) |
| Chrome and Edge ZIP, each | 1,841,288 bytes | 1,843,820 bytes |
| Firefox ZIP | 1,847,542 bytes | 1,849,796 bytes |
| Widget startup sample | 191 ms | 212 ms |
| CDP JS heap sample | 13,963,364 bytes | 11,582,700 bytes |
| CDP main-thread task time in 1.5 s | 52 ms | 44 ms |
| Two-profile P2P readiness including navigation | 521 ms | 243 ms |
| Recent message delivery | 100 unique messages per profile, two socket interruptions | Same workload passed. Added late/duplicate ACK, resend, scope exit and history checks. |
| Multi-peer | No equivalent measurement | 2/5 fully ready in 1.60/2.03 s. One sender reached 1/4/9/19 peers in 40/52/146/2,578 ms respectively. Full mesh missed its 25 s wait at 10/20. |
| Storage | Simulated legacy migration and two-tab sync | Transient read retry and transaction-level reaction merge tested. Exact upgrade failed. |
| Test coverage and audit | 11 unit tests, 3 controlled browser tests, Firefox load, 70 high development advisories | 17 unit tests, 3 expanded controlled browser tests, native Chrome and Firefox messaging, exact-package tests, load and lifecycle harnesses, 61 high development advisories |

Startup and resource values are individual samples from the same host and fixture. They can vary with GC and machine load. CDP task time describes one renderer. No OS-wide CPU, browser RSS or per-peer traffic comparison was captured.

In the 20-tab matrix the sampled renderer's heap ranged from 11.85–14.57 MB with the widget closed or open and task time from 16–44 ms per 1.5 s. Closed tabs retained one signaling socket each so the widget could receive history, presence and notifications. Closing 19 tabs returned the socket count to one.

The 30-minute soak switched scopes, interrupted signaling, opened and closed spare tabs and checked one unique, acknowledged message in each cycle. It held two signaling sockets at the sampling points. The sampled heap ranged from 10.91–17.29 MB and finished at 13.81 MB after starting at 15.04 MB. Main-thread task time accumulated to 43.03 seconds at the final sample. No page errors were recorded. Pending timers, listener count, OS CPU, browser RSS and active WebRTC counts were not sampled.

The mesh cap remains 32 remote sessions per room. A larger-room design would require a measured tradeoff between limiting full-mesh concurrency and introducing a topology or service change. Use the current evidence to scope small-room testing.

## Packages

| Browser | ZIP under `.output/` | Unpacked directory under `.output/` | SHA-256 |
| --- | --- | --- | --- |
| Chrome | `ghost-chat-0.7.0-chrome.zip` | `chrome-mv3/` | `3503bac99089b9bc0866198251a0279d3b155052a226dacbbc2f936822360a4a` |
| Edge | `ghost-chat-0.7.0-edge.zip` | `edge-mv3/` | `3503bac99089b9bc0866198251a0279d3b155052a226dacbbc2f936822360a4a` |
| Firefox | `ghost-chat-0.7.0-firefox.zip` | `firefox-mv2/` | `8c89b4fac0ee3f9ddee393e8a144003573f2466f4a72233b4e9391bc605db457` |

The published Chrome 0.6.4 asset used for the upgrade matches the GitHub asset digest `490889f74694efa664776635922276ba702065e73aaa24d9e529a82a6546d12d`.

## Feature parity

| Feature | Evidence | Result |
| --- | --- | --- |
| Floating widget and composer | Chromium and Firefox browser runs | PASS |
| Drag and resize | Preserved interaction handlers | BLOCKED, manual |
| Domain and Global chat | Controlled Chromium, public Artico and Firefox | PASS |
| Profile | Firefox onboarding and Chrome persisted profile check | PASS |
| Avatars | Firefox rendering and URL-policy unit tests | PASS for rendering. Custom uploads await manual coverage |
| Replies and mentions | Wire schemas and preserved UI | BLOCKED, interactive exchange |
| Reactions | Concurrent transaction test and bounded packet dedup | PASS for storage. UI and exact upgrade checks open |
| Images and Markdown | URL and avatar safety unit tests | BLOCKED, attachment and rendering interaction |
| Typing and away | Preserved protocol and UI | BLOCKED, interactive timing |
| Danmaku | Preserved setting and rendering path | BLOCKED, interactive coverage |
| Notifications | Chromium registered exactly one active notification per message across two receiving tabs | PASS for browser registration. Desktop appearance, click and Firefox notification checks remain open |
| Trending and New & Rising | Ranking unit tests and runtime tab visibility | PASS for sorting and presence. Live ranking checks open |
| Suggested rooms and Active rooms | Existing runtime room lists and ranking unit tests | BLOCKED, live join and ranking |
| Ghost Town | Preserved room routing | BLOCKED, manual join |
| Site signals and Web3 context | Risk unit tests and Chromium/Firefox control visible | PASS for tested signals |
| Wallet detection | Risk policy unit checks and unchanged injected script | BLOCKED, real browser wallet or provider fixture |
| Theme | Existing light and dark controls, light fixture rendering | BLOCKED, interactive dark and system changes |
| Simulated bots and simulated AI | Unit generation and controlled UI, both Chromium scopes | PASS |
| Connection labels and send feedback | Real and mocked transport, labels and ACKs | PASS for exercised states |
| Host CSS, focus, scroll and narrow viewport | Prior baseline evidence, existing layout | BLOCKED, current interactive matrix |

## Manual acceptance

1. **Browsers and UX.** Install the exact candidate in disposable Chrome, Edge and Firefox profiles using [the install steps](./TESTING.md). Check first setup, avatar, theme, drag, resize, narrow viewport and host page focus. Exchange a reply, mention, reaction, image and Markdown link. Use Trending, New & Rising, suggested rooms, active rooms and Ghost Town. Confirm separate real, bot and AI counts in Local and Global. Check the site panel with and without a wallet provider and without requesting any account access.
2. **Cross-network and TURN.** Use two devices on different internet connections, one on a mobile hotspot. Send in both directions in Local and Global. Repeat under UDP restrictions with and without an isolated TURN configuration. Record browser versions, selected ICE candidate types, timings and delivery state. Cover IPv4 and IPv6 where available. Treat a local relay check separately.
3. **Physical lifecycle and resources.** Background the tabs and check one notification across several windows and tabs. Click it and confirm the original tab opens. Sleep and wake the computer. Switch networks and take the browser offline and online. Test back/forward navigation and a full browser restart. After each transition, check readiness, delivery and exactly one stored message in each profile. Repeat with a 60-minute and a multi-hour workload.
4. **Upgrade and rollback.** Load 0.6.4 into two disposable profiles, keep the original paths and exchange messages on two HTTPS origins. Preserve the same extension ID and profile when updating to 0.7.0. Confirm the profile, widget state and older messages after restart. Create a message and reaction and verify their persistence. Inspect the retained legacy keys, then reload 0.6.4 without uninstalling. Confirm legacy history still loads and track the v2-only records using the [rollback plan](./PROTOCOL_TRANSITION.md). Attach a failure trace if background replies are absent.
5. **Scale.** Repeat 10, 20, 32 and 33+ profiles with several senders across different machines. Record per-profile counts and unique recipients, duplicate rate, reconnect recovery, process CPU and memory, and network use. Keep the existing cap and confirm admission remains bounded at and above it.
