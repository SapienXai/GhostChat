# GhostChat 0.7.0 Foundation & Stability

The later [0.7.0 certification report](./CERTIFICATION_0.7.0.md) records the independent baseline rerun, networking and storage hardening, current ZIPs and remaining production blockers. The measurements and artifact hashes below belong to the foundation candidate.

**Decision: NO-GO for production. Candidate packages are ready for acceptance testing.**

The baseline was clean `master` at `2fb46ff`. A frozen install exposed 14 TypeScript errors and a Chrome packaging failure due to undeclared imports. A minimal import/dependency repair provided the comparable 0.6.4 browser build. That build also exposed that the Edge manifest omitted the product name, extension permissions, toolbar action and icon configuration.

The 0.7.0 candidate has a shared bounded room transport, receiver acknowledgements, a versioned validated protocol, origin-only sharing, an opt-in Global relay, extension-owned history, a tested migration, separately labeled simulated presence and deterministic discovery aggregation. The previous GitHub workflow could enter its release job from pull-request validation. The candidate separates checks from explicitly dispatched artifact preparation and manual publishing.

## Priority findings and disposition

| Priority | Baseline | Candidate |
| --- | --- | --- |
| P0 | Page paths and metadata crossed the P2P boundary. Page-origin storage held history. | Origin-specific serialization, opt-in Global sharing and extension-origin history. Legacy data copied and retained. |
| P0 | Retried sends could use the active room after switching. “Ready” conflated joining and delivery. | Room-bound confirmation state, scoped retries and distinct labels for no target, pending and acknowledged text. |
| P0 | Peer input used permissive runtime schemas and a reference-capable serializer. Untrusted history could replace existing records. | Versioned JSON rooms, input bounds, peer ID binding, immutable known message body, rate limits and documented history provenance limits. |
| P1 | Socket adapter unused. Artico's built-in path could drop listeners after disconnect. | The local Socket.IO adapter owns jittered retry and handshake timeout. Artico room instances use scoped listeners and bounded ICE queues. |
| P1 | Global discovery reports could treat heartbeat as message activity. | Timestamp defaults to zero and advances on observed text. Freshness, counter limits and stable sorting apply to snapshots. |
| P1 | Simulated counts blended with real peer counts. Risk context looked like verified trust. | Same simulated characters, separate presentation and neutral wallet, HTTPS and contract context. |
| P1 | Edge packaging built an incomplete manifest. Releases were coupled to CI. | Edge permissions and icons validated, deterministic release ZIP generation and an explicitly authorized publish path. |
| P2 | Heavy startup bundle, stale metadata work, small-viewport overflow, IME handling and mutating lint. | Removed unused dependencies, cached metadata scans, bounded panel size, IME protection and strict read-only lint. Existing bundle-size warnings remain. |

Feature inventory includes the floating widget, Local and Global chat, presence, profiles/avatars, away/typing, reactions, replies, mentions, image attachments, Markdown, history exchange, notifications, Trending, New & Rising, suggested and active rooms, Ghost Town, Danmaku, Web3 context, wallet detection, risk signals, simulated bots and AI, options, theme and all three distributions. The table below distinguishes code preservation from scenarios exercised at runtime.

| Area | Runtime evidence |
| --- | --- |
| Floating widget, Local/Global chat, simulated presence, migrations | Chromium extension tests |
| Same-domain P2P, 100 messages, duplicate checks, two interruption/reconnect cycles, refresh, domain isolation | Chromium WebRTC with controlled Socket.IO signaling |
| Fresh two-profile round trip using existing public service | Chromium, release configuration; one message and application acknowledgement |
| Storage across two same-origin tabs | Chromium, signaling stopped in the migration test |
| Rankings, risk signals, privacy transforms, oversized/malformed input, sender binding, scoped retries | Unit and integration tests |
| Firefox | Exact ZIP loaded as a temporary add-on in Firefox 159.0; widget opened |
| Chrome, Edge, Firefox packaging | ZIP integrity, manifest and file checks. Edge build also tested under Chromium; native Edge engine session still pending. |
| Notifications and UI isolation | Chromium registered an extension notification for a background tab. A 390×760 Chromium viewport passed aggressive host CSS, host input, SPA routing and click-to-open external images. OS notification interaction and broader cross-browser coverage remain open. |

## Before and after

Bundle bytes use the repaired baseline and verified candidate. Sample metrics use Playwright Chromium on the same Mac, three fresh profiles per version. Startup measures navigation to visible composer. Heap is CDP JavaScript heap after the widget opens. Task time is CDP main-thread task duration over 1.5 seconds, a short load proxy. These measurements have no OS-wide CPU or memory coverage.

| Metric | Repaired 0.6.4 | 0.7.0 |
| --- | ---: | ---: |
| Chromium content script | 2,143,757 bytes | 2,024,187 bytes (−5.6%) |
| Chrome ZIP | 1,853,647 bytes | 1,841,288 bytes |
| Edge ZIP | 1,853,510 bytes | 1,841,288 bytes |
| Firefox ZIP | 1,852,435 bytes | 1,847,542 bytes |
| Startup, median | 186 ms | 186 ms |
| JS heap, median | 14,452,368 bytes | 14,396,612 bytes |
| Short main-thread task sample, median | 56 ms | 54 ms |
| P2P ready latency, two local profiles | No comparable baseline | 405–604 ms observed with controlled signaling, including navigation |
| Delivery and reconnect | No automated baseline | 100 of 100 unique messages in both profiles and two forced reconnect cycles |
| Unit and integration tests | No project suite | 11 passed |
| Production advisories in pnpm audit | 13 high and 9 moderate | 0 reported |

The production archives are byte-for-byte identical across two consecutive runs on the pinned local toolchain. Chrome and Edge use the same Chromium package contents. Build output contains installable unpacked folders beside the archives.

| Archive | SHA-256 |
| --- | --- |
| `ghost-chat-0.7.0-chrome.zip` | `ca6c092253745f6c1f95a36f28516356ecffaff81e82f20de43495c4849f594b` |
| `ghost-chat-0.7.0-edge.zip` | `ca6c092253745f6c1f95a36f28516356ecffaff81e82f20de43495c4849f594b` |
| `ghost-chat-0.7.0-firefox.zip` | `a96519ebc8b77925caf20b4f3935331c117cc338b206f78a6f765be63d9adc0d` |

## Verification and readiness

- Frozen install, strict non-mutating lint, TypeScript, unit/integration, production dependency audit and manifest/artifact verification passed locally. The full audit prompted removal of the old task runner and targeted tar and shell-quote patches. CI gates critical alerts across the full graph. The resulting full audit reported zero critical alerts. High-severity advisories remain in inherited development tooling, including Vite and dependencies of the upstream extension publisher.
- Browser automation covers three controlled Chromium scenarios, one public Artico round trip and one exact-package Firefox smoke. Browser tests use disposable profiles.
- Published 0.6.4 update URLs returned HTTP 200 for the release page and all platform ZIPs. Candidate package version is 0.7.0 and public update metadata still points to 0.6.4.
- 0.6.x and 0.7.0 use separate live rooms. Users in a conversation need the same protocol generation.
- Owner acceptance still needs native Edge, cross-network NAT/firewall and TURN behavior, sleep/restart, notification delivery and broader interactive regression checks. The short Chromium samples cannot establish performance bounds across machines.
- The landing page remains outside the candidate UI changes. It contains placeholder `#` links for iOS, Android, web and Discord, a placeholder YouTube embed, and unverified anonymous/secure-chat and Web3 identity claims. The tracked file alone does not establish which landing content is deployed.

Development branch is `codex/ghostchat-0.7.0-foundation-stability`. Baseline repair `2873c11`, runtime foundation `b4b4b25`, initial test and workflow setup `bdd3265`. See the branch history for the deterministic packaging and final verification documentation. Production deployment, store publishing and master merge require separate approval.
