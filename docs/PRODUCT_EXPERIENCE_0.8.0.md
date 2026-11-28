# GhostChat 0.8.0 Product Experience

Candidate branch `codex/ghostchat-0.8.0-product-experience` starts at master `c26d508e919f62e9ae2673e130fabf2c3e37d706`. The existing [0.7.0 certification](./CERTIFICATION_0.7.0.md) and the [published 0.6.4 release](https://github.com/SapienXai/GhostChat/releases/tag/v0.6.4) are separate from this candidate.

## Product decisions

| Baseline problem                                                  | Change                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A timed example conversation sat behind profile setup             | The first-run form shows the actual site, an editable random profile, one join action and peer-sharing limits. Setup no longer writes sample history. Returning profiles keep their name, avatar and preferences.                                                                      |
| The panel mixed chat scope with ranking links                     | Chat and Discover are destinations with keyboard tab navigation. Local and Global stay visible, and the header and composer identify the current target. Draft text, mentions and attachments stay with the selected room for the life of the tab.                                     |
| An empty room showed multiple large cards and ambiguous activity  | Ghost Town distinguishes waiting for peers from connection recovery. Users can write their own message, explicitly send a starter or open Discover or Global.                                                                                                                          |
| Live rooms, curated suggestions and ranking signals looked alike  | Discover groups Rooms, Trending and New & Rising. Active counts reflect shared presence. Suggested projects and their snapshot details carry separate labels. Project opens use a new tab. The ranking calculations are unchanged.                                                     |
| Presence and trust controls were small and hover-dependent        | Click and keyboard popovers expose humans, simulated bots, simulated AI, shared sites and Site Signals. The human count explains self-inclusion. Wallet presence is context and the heuristics explain their limits.                                                                   |
| Message actions competed with content and settings were ungrouped | Desktop actions appear on hover or focus, and remain visible with coarse pointers. A Latest messages button returns the reader to the bottom. Settings group Profile, Appearance, Chat & notifications, Privacy and About. The connected state replaces the redundant room-join toast. |

The ghost launcher, drag, resize, per-site widget persistence, message controls, browser notification behavior and Danmaku remain available. Transport, v2 room routing, Artico, storage namespaces, the extension ID contract, migration and public metadata are unchanged. The MV3 worker still uses WXT's versioned script path. The extended CI archive path derives the candidate version from `package.json`. No package permissions or dependencies were added.

## Browser evidence

Local evidence lives under `.output/experience/` in the dedicated 0.8.0 worktree. Native Chrome 158.0.8127.38 and Microsoft Edge 158.0.4370.45 ran disposable profiles on Apple Silicon. Firefox evidence uses Playwright Gecko 159.0 and the exact temporary add-on. Network details below distinguish the loopback TLS fixture from public Artico.

| Scenario                                               | Observed result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh install, returning profile, scope and navigation | Chrome and Edge opened setup, edited a generated profile, joined Local with site sharing off, switched scope without exposing the other draft, navigated by keyboard and restored the profile and saved message after reload. Chrome additionally exercised Shift+Enter and a composing Enter event.                                                                                                                                                                                                                         |
| Quiet and active Local, Global, discovery              | Opened the empty and active experiences. Exact Chrome exercised the first-message and Global actions, all three Discover views, an opted-in active room, curated navigation and return.                                                                                                                                                                                                                                                                                                                                      |
| Chat and delivery                                      | Chromium default browser regression exchanged 100 messages in each direction, checked room isolation, reconnect and legacy history synchronization. Native Chrome checked typing, reply, mention, reaction, Markdown, inline image and external image consent. The real five-minute inactivity test showed Away and cleared it on interaction. Chrome and Edge checked older-message reading and Latest messages.                                                                                                            |
| Signals and presence                                   | Chrome checked Local and Global simulated groups. Firefox exact-package messaging checked both scopes, simulated groups, history reload and rejoin. Firefox with signed MetaMask and a provider-free control showed the same risk result. The wallet check used an isolated profile without accounts or connection requests.                                                                                                                                                                                                 |
| Settings, layout and system behavior                   | Chrome verified avatar upload, light/dark/system choices, drag, horizontal resize, notification and Danmaku preferences, and privacy opt-in. Chrome and Edge checked widths down to 320 px and hostile host CSS. The 390 px first-run test and the 480 px dark screenshots cover narrow layouts. Native Chrome also verified 125% browser zoom, system dark, forced colors, reduced motion and host keyboard isolation. The installed 0.8.0 About view checked the 0.6.4 public metadata without offering an older download. |
| Lifecycle and resources                                | Native Chrome checked BFCache, offline/online, worker restart and recovery from unanswered history reads. It passed 100 scope changes, eight reconnects per profile, 100 widget cycles and Danmaku root/timer cleanup. Chrome and Edge registered one browser notification per message across two receiving tabs.                                                                                                                                                                                                            |
| Exact v2 upgrade                                       | The certified 0.7.0 and 0.8.0 ZIPs exchanged messages and peer ACKs in both directions in Local and Global under the TLS fixture. Replacing the 0.7.0 package at the same absolute path preserved the ID, profile settings, widget position and Local/Global history. A new message and saved history survived reload.                                                                                                                                                                                                       |
| Public Artico                                          | Native Chrome and Edge exchanged messages and received ACKs over public Artico with the exact 0.8.0 package. The screenshots also use synthetic messages and disposable profiles.                                                                                                                                                                                                                                                                                                                                            |

The code checks are `pnpm lint`, `pnpm check`, 19 unit/integration cases, default Chromium E2E, Firefox smoke, production audit, and `pnpm release:build-all` followed by `pnpm release:verify-local`. Relevant detailed logs include `mixed-v2-final.log`, `parity.log`, `resources.log`, `public-artico.log`, `firefox.log` and `wallet.log`. Duplicate DOM detected in the initial UI run came from using the same React key for the history and composer siblings. They now have distinct keys, and the reading and legacy-history regressions assert one visible history/message copy.

## Before and after

The matching `before/` and `after/` files are actual Chrome captures with the same synthetic site and disposable profiles. They cover first run, quiet Local, active Local, Global, discovery, Site Signals, human/bot/AI presence, a 480 px dark widget 480 px dark settings and the revised 125% zoom check. The matching screenshots are also in `screenshots-before-after.zip`. The baseline Discover capture shows the former Trending destination. Subject and messages are synthetic.

### Performance

Exact Chrome builds on the same Mac, same fixture and procedure per metric. Startup is navigation through a visible composer. Theme timing is Save through the reflected appearance. Scope timing is the keypress through the selected state. Timings include browser automation overhead and are descriptive medians.

| Metric                                                          | Samples per version |     0.7.0 |     0.8.0 |
| --------------------------------------------------------------- | ------------------: | --------: | --------: |
| Widget startup                                                  |                   7 |    245 ms |    258 ms |
| Scope switch                                                    |                  10 |  16.30 ms |  11.81 ms |
| Theme save and reflection                                       |                  10 | 225.40 ms | 222.18 ms |
| Content JavaScript, gzip                                        |       packaged file | 894,526 B | 861,868 B |
| Content CSS, raw                                                |       packaged file | 138,142 B | 103,921 B |
| Renderer heap after 100 sends, natural GC                       |                   3 | 17.56 MiB | 31.30 MiB |
| Renderer heap after 100 sends, forced GC                        |                   3 | 13.31 MiB | 12.79 MiB |
| Renderer heap after reload with 100 stored messages, natural GC |                   3 | 38.04 MiB | 26.40 MiB |
| Renderer heap after reload with 100 stored messages, forced GC  |                   3 | 12.05 MiB | 11.61 MiB |
| Renderer heap after 100 widget cycles, natural GC               |                   3 | 15.23 MiB | 14.44 MiB |
| Renderer heap after 100 widget cycles, forced GC                |                   3 | 10.12 MiB |  9.43 MiB |

The immediate natural-GC sample after 100 sends varied from 17.10 to 32.80 MiB in 0.7.0 and 14.40 to 37.12 MiB in 0.8.0. It measures the heap at a browser-dependent collection point during allocations, whereas forced GC measures the retained heap at that checkpoint. The post-GC median fell about 4% and listener medians were 749 and 748. The natural-GC burst remains worth monitoring in longer, attachment-heavy sessions. These samples do not establish a memory ceiling. In the 100-switch and 100-cycle checks, obsolete network resources returned to zero and widget document/shadow click listeners stayed at 2/1. See `{baseline,candidate}-{startup,history,transitions,cycles}.log` and `resources.log`.

## Install and try

Build outputs are in this 0.8.0 worktree's `.output/`. The compiled package version is 0.8.0 and the bundled public update document still points to 0.6.4.

| Target  | Unpacked folder | ZIP SHA-256                                                        |
| ------- | --------------- | ------------------------------------------------------------------ |
| Chrome  | `chrome-mv3/`   | `53a74a4fc1cc9a5c57edba8dcbfa3a4585858873b7d0c55931b91a0ffd82708a` |
| Edge    | `edge-mv3/`     | `53a74a4fc1cc9a5c57edba8dcbfa3a4585858873b7d0c55931b91a0ffd82708a` |
| Firefox | `firefox-mv2/`  | `4f571de2a3170fcc67f046346799dfedfc646f8c853feacafe8ac8ce587e805e` |

1. In a clean disposable Chrome or Edge profile, open `chrome://extensions` or `edge://extensions`, enable Developer mode and use Load unpacked with the matching folder. In Firefox use `about:debugging` and Load Temporary Add-on on the Firefox ZIP. On an HTTPS site, open the ghost, join Local, send a synthetic message, explore Discover and check Site Signals and presence. Open Settings and try appearance, notifications, Danmaku and privacy.
2. For upgrade, start with the exact 0.7.0 ZIP in a disposable profile. Keep the browser profile and extension identity. In Chromium, replace files at the same absolute unpacked directory, then reload the extension. Reopen the same sites and check profile, preferences, Local/Global history and widget position. Send a new message to a v2 peer.

The engineering and product candidate is ready for owner review on the tested browsers. Store signing and physical network/sleep/OS-notification acceptance are outside this run. The 0.7.0 status remains **22 PASS, 0 FAIL, 3 BLOCKED** and its separate production decision remains NO-GO. The 0.8.0 build is a branch candidate.

## Final-polish candidate

The final-polish branch starts at reviewed master `45cc427c1f3020c99e9303a85a84e226a8c2c290`. Its runtime and build inputs are frozen at `ab9cb34db2a4a27b5d9773da4cd5f08554568c74`. The reports and checksums above identify the earlier candidate.

### What changed

- The compact peer-confirmation cue means at least one peer accepted that specific outgoing message. Its accessible label and the message menu both describe the confirmation. Pending uses a clock. Local only and Delivery unconfirmed remain visible on their individual messages. A room-scoped live region reports transitions from pending without speaking restored history.
- On a fine pointer, message actions appear on row hover, focus or when the menu is open. Coarse and hybrid devices keep an explicit touch target. The slot stays the same width. The existing header, launcher, composer and theme behavior carry forward.
- Ghost Town distinguishes history loading and errors, quiet rooms waiting for a peer, connected rooms awaiting a first message, connection progress and offline states. Quiet rooms prioritize Discover. Connected rooms prioritize writing. The starter inserts editable text at the end of the current room’s draft, within the composer limit. It retains mentions, attachments and reply context.
- The measured large-history path uses the already installed React Virtuoso above 200 records. The ordinary list remains for shorter conversations. Both use the same chronology and grouping rules. Stable IDs, older-reply navigation and a retained-message check support navigation across the rendered window. The retention limit, wire protocol and storage model carry forward.

### Runtime evidence

The native capture uses disposable Chrome 158 profiles, the same synthetic conversation and the 800-pixel viewport height. `.output/final-polish/visuals/{before,after}/` contains 320, 390, 480 and 1280 px views for grouped chat, an open message menu, quiet Local, Global, Discover and a saved unconfirmed send. The 320/390 views use light and the 480/1280 views use dark. Synthetic delivery history uses the actual storage format, and active Local and Global conversations use two browser peers. The before package is the exact Chat UI Polish package verified by the [reviewed master CI](https://github.com/SapienXai/GhostChat/actions/runs/46149731913).

The direct upgrade exercise uses the published Chrome 0.6.4 ZIP with SHA-256 `490889f74694efa664776635922276ba702065e73aaa24d9e529a82a6546d12d`. The Chrome 0.7.0 interoperability reference has SHA-256 `1ad58808769f8692cb9b78157ea54af95783eb0411b86a768adb068dae3bd7b8`. Independent profiles use the same unpacked path through upgrade and rollback, retain legacy history on two origins and attest actual service worker source against the ZIP. Read the local `.output/final-polish/upgrade.log` for exact delivery, profile, reaction, restart, rollback and protocol-separation assertions. Signed stores, Edge direct upgrade and Firefox direct upgrade are separate channels.

### Long-history measurements

Baseline and final used the same native Chrome 158 macOS executable, installed production-mode bundles, isolated WSS/WebRTC fixture, 480 × 800 viewport and three disposable profiles per scenario and phase. Each sample opened the actual stored history, inspected an older reply, scrolled, typed, switched scopes, resized to 390 and back, and reloaded. Elapsed timings include Playwright overhead. Cells show a median and its min–max band. Persisted bytes are the UTF-8 JSON measurement of returned records, including any join prompt retained by the normal storage contract. Each benchmark includes realistic authors, Markdown and a cross-history reply. Mixed runs also add mentions, reactions and bounded inline images.

| Room / fixture    | Persisted records / bytes | Open ms                             | Reload ms                           | Input ms                   | DOM nodes after GC                              |
| ----------------- | ------------------------- | ----------------------------------- | ----------------------------------- | -------------------------- | ----------------------------------------------- |
| Local 100 text    | 101 / 29,412              | 244 [240–252] → 236 [222–242]       | 136 [130–145] → 145 [132–145]       | 15 [14–16] → 15 [15–15]    | 7,093 [7,093–7,093] → 8,144 [8,144–8,144]       |
| Local 1,000 text  | 1,001 / 292,404           | 504 [494–507] → 471 [466–490]       | 659 [656–663] → 352 [349–353]       | 68 [66–68] → 10 [10–11]    | 65,472 [65,472–65,472] → 1,101 [1,101–1,101]    |
| Local 5,000 text  | 5,000 / 1,468,864         | 1,685 [1,660–1,700] → 491 [489–491] | 3,108 [3,082–3,140] → 362 [362–364] | 306 [303–332] → 10 [10–10] | 324,826 [324,826–324,826] → 1,202 [1,202–1,202] |
| Global 100 text   | 100 / 40,950              | 274 [260–280] → 262 [255–262]       | 124 [123–136] → 125 [125–136]       | 16 [15–20] → 16 [15–16]    | 8,071 [8,071–8,071] → 8,476 [8,476–8,476]       |
| Global 500 text   | 500 / 205,208             | 391 [381–398] → 513 [508–514]       | 283 [279–285] → 379 [377–391]       | 45 [38–45] → 9 [9–10]      | 37,913 [37,913–37,913] → 1,138 [1,138–1,138]    |
| Local 100 mixed   | 101 / 35,730              | 240 [239–241] → 244 [239–244]       | 151 [149–154] → 152 [150–157]       | 16 [16–17] → 17 [17–17]    | 8,085 [8,085–8,085] → 9,141 [9,141–9,141]       |
| Local 1,000 mixed | 1,001 / 366,660           | 557 [557–559] → 475 [475–495]       | 734 [711–743] → 347 [345–352]       | 74 [73–78] → 10 [9–10]     | 75,549 [75,549–75,549] → 1,101 [1,101–1,101]    |
| Local 5,000 mixed | 5,000 / 1,850,709         | 1,947 [1,947–2,014] → 491 [482–502] | 2,926 [2,859–3,376] → 366 [362–368] | 379 [377–380] → 10 [10–11] | 375,264 [375,264–375,264] → 1,314 [1,314–1,314] |
| Global 100 mixed  | 100 / 47,273              | 273 [253–275] → 277 [263–278]       | 137 [136–141] → 139 [137–139]       | 16 [12–16] → 17 [15–17]    | 8,145 [8,145–8,145] → 8,555 [8,555–8,555]       |
| Global 500 mixed  | 500 / 242,418             | 410 [392–410] → 508 [499–518]       | 280 [278–285] → 378 [378–379]       | 46 [39–46] → 10 [9–10]     | 38,311 [38,311–38,311] → 1,139 [1,139–1,139]    |

Large Local histories justified mounting a window of rows. In the 5,000-record mixed case, the median composer interaction dropped from 379 to 10 ms and reload from 2,926 to 366 ms. The 100-record paths remain ordinary lists. At the Global limit, first open was about 0.10–0.12 seconds slower and input was approximately 0.04 seconds faster per interaction. This is the measured initial-window trade-off. All 500 Global records remained stored.

The detailed `.output/final-polish/benchmark-matrix.tsv` separates natural and forced GC and records the composer, older-reply, scope, resize, scroll, Long Task, rendered row, listener and whole-profile process measurements. Read `benchmark-before.log` and `benchmark-after.log` for the 60 samples. The reload Long Task observer covers the last loaded document. The 12-frame scroll sample is descriptive. Whole-profile RSS/CPU includes all child processes and the Options tab.

A separate 1,000-record mixed run in each package measured a real incoming message while tailing and while reading older history. Tail delivery was visible in 208 → 134 ms. Storage observation while reading was 286 → 71 ms. These are one-run end-to-end observations. Both runs exercised older-reply navigation, Latest messages, resize, repeated close/open and scope toggles, and spare-tab removal back to the two expected signaling sockets.

### Package and publication evidence

| Target      | Unpacked directory     | Exact candidate ZIP SHA-256                                        |
| ----------- | ---------------------- | ------------------------------------------------------------------ |
| Chrome MV3  | `.output/chrome-mv3/`  | `8c76d556639aca314151c07a5d3ed6a28e500d94d3ffe56813baca46ebdf1c23` |
| Edge MV3    | `.output/edge-mv3/`    | `8c76d556639aca314151c07a5d3ed6a28e500d94d3ffe56813baca46ebdf1c23` |
| Firefox MV2 | `.output/firefox-mv2/` | `72e9479b17870e3475583b949ddb824d2ad19cb23f4c3e81fc3101241efb58ec` |

The metadata rehearsal changed only the `update.json` entry in every ZIP and produced three new archive hashes. The evidence `.output/final-polish/metadata-rehearsal.tsv` compares every entry for the isolated rehearsal. The tested candidates and public master metadata advertise 0.6.4, which is also GitHub Latest. Follow the [0.8.0 approval checklist](./RELEASE_CHECKLIST.md#prepare-080-for-owner-approval) for publication order and the website fallback correction. The [0.8.0 release notes](./RELEASE_NOTES_0.8.0.md) include direct upgrade and rollback.

### Owner-only acceptance

- **G07 network switch.** Install the exact candidate on two devices using independent internet connections, such as home Wi-Fi and a cellular hotspot. Exchange Local and Global messages in both directions. Switch one device’s network without refreshing and repeat. Record recovery time, per-recipient copy count, visible send status and network/ICE type if available.
- **G17 physical sleep.** Keep one peer awake and sleep the other with the browser open. On wake, exchange fresh messages in both scopes before reloading. Look for one copy, retained history, per-message confirmation and recovery without a stuck composer. Record sleep duration, reconnect time and any manual action.
- **G20 OS notifications.** In Chrome, Edge and Firefox, allow notifications, open two copies of the same site and send from a second profile while the site is out of focus. Verify one native alert, click it to focus the existing receiving tab, then send again with that site focused to verify suppression. Confirm Away and return, and record browser/OS versions and the exact package hash.

These are open physical gates. The 0.7.0 historical record remains **22 PASS, 0 FAIL, 3 BLOCKED**. Signed publisher identities, update and recovery remain separate owner gates.
