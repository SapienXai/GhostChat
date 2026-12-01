# GhostChat 0.8.1 network test candidate

## Diagnosis

GitHub v0.8.0 and `origin/master` resolve to `971fb6b9d0dbccaef766af9047856f23647fee60`. The three downloaded archives matched the release digests. Chrome and Edge were byte-identical. The Firefox archive used the same production Artico endpoint and v2 message format. There was no configured production TURN service in these archives.

On one Mac, two disposable profiles running the released Chrome package exchanged a Local message over public Artico and returned an ACK. The released Firefox package also passed the two-profile Local and Global smoke over public Artico. A separate run with the released Chrome package put the apex and `app.` hostname in different Local rooms. The send showed `Local only`. The hostnames in these tests were synthetic and served inside the browsers. The signaling endpoint and WebRTC connections were real. The failure between the owner's physical machines could not be isolated without those machines, their networks and snapshots from the same failed attempt.

Artico's public endpoint accepted WebSocket connections. A polling probe returned HTTP 400 `Transport unknown`, so switching to HTTP polling would require a signaling service with explicit server support. [Artico server source](https://github.com/matallui/artico/blob/main/packages/server/src/index.ts)

## Recovery and diagnostics

- Discovery retries use bounded backoff, re-advertise the room without disconnecting healthy peers and continue after the initial recovery window. Quiet rooms re-advertise infrequently when peer identity has not been established.
- Competing SDP offers resolve deterministically. Candidates wait for the appropriate offer and remote description. Negotiation timeout and channel error close the failed Artico call. A data channel that opens without completing profile exchange has a separate timeout and re-enters discovery.
- `Connected` requires a validated profile handshake. ACKs require an admitted sender for the pending packet. Reconnect retains bounded duplicate detection for the active room. Pending messages enter a terminal state when their targets are lost. The extension never treats a socket connection or a local save as a delivered message.
- Developer diagnostics are off by default. In the extension Options page developer console, run `await chrome.storage.local.set({'ghostchat.networkDiagnostics.v1': true})`, then reload the test chat. Filter its console by `[GhostChat network]`. Collect only those lines from each machine. The event counters contain no IDs, room names, URLs, addresses, SDP, candidates, message content or credentials. Disable with `await chrome.storage.local.remove('ghostchat.networkDiagnostics.v1')` and reload the chat. Keep general console logs and browser WebRTC dumps private.

## Domain room migration and compatibility

Local routes use registrable domains from a pinned Public Suffix List, including private suffixes. URL parsing normalizes IDNs to ASCII. Unknown suffixes, localhost and IP hosts retain exact hostname isolation. Discover grouping, site stats, presence, unread attribution and notification labels use the canonical Local room. Discover links retain an available site hostname. Notification visibility and activation still use the actual tab and source origin.

History stays in source-origin IndexedDB buckets. The upgrade projects old Local room IDs into the canonical room at read time. Stored legacy IDs remain available for rollback. Running the projection again gives the same result. The upgraded Local room exchanges live messages. It neither replays an origin's saved history to a wider set of peers nor imports history snapshots from them.

0.8.0 and 0.8.1 share the existing Global wire format and lobby. The unified Local namespace is intentionally isolated from legacy Local rooms, including on the apex. Reusing the legacy Local room would let 0.8.0 peers automatically relay saved history to subdomains newly admitted by 0.8.1. Both participants need 0.8.1 for unified Local chat. Packet envelopes and ACK rules are unchanged.

## Production transport options

0.8.1 still uses peer-to-peer ICE by default, with STUN from Google and Cloudflare. With a valid short-lived TURN configuration and `relayOnly: false`, ICE can select a relay when direct candidates fail. Configured relay-only mode is reserved for testing or an explicitly selected deployment policy. The test candidate embeds no TURN credentials and has no live credential broker.

A low-operations pilot would use managed Cloudflare Realtime TURN with UDP plus TLS on TCP 443 and an authenticated server-side broker. Use short TTLs, issue credentials only to eligible clients, enforce quotas and monitor outbound relay bytes. Keep the provider API key server-side. Cloudflare documents a 1,000 GB free tier and US$0.05 per outbound GB beyond it. For example, 1,100 GB of metered use would cost US$5 for TURN, excluding the broker and any tax. Self-hosted coturn trades service pricing for a public-IP VM, outbound traffic and operational ownership. No hosted resources were created. [TURN pricing](https://developers.cloudflare.com/realtime/turn/faq/) · [Credential generation](https://developers.cloudflare.com/realtime/turn/generate-credentials/) · [TURN protocols and ports](https://developers.cloudflare.com/realtime/turn/)

Public Artico remains a single discovery dependency. A second independent server would split peers during partial outages. An owner-controlled endpoint with shared peer and room routing across instances, monitoring and a coordinated cutover is the safer next step if an availability target warrants it. WebRTC data connections and TURN do not remove the need for signaling.

## Verification evidence

| Scenario                                                                                            | Evidence                                                                                                                                                                                                                                                                   | Outcome                  |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Released 0.8.0 archive and public endpoint                                                          | GitHub asset SHA-256 verified for all three archives. Public WebSocket negotiation and acknowledged sends in native Chrome 158 and Firefox 159.                                                                                                                            | PASS, one machine        |
| 0.8.0 apex versus subdomain                                                                         | Released Chrome, public Artico, two profiles. The losing recipient got no packet and the sender recorded `Local only`.                                                                                                                                                     | Reproduced               |
| Final 0.8.1 archives, public Artico                                                                 | Native Chrome 158 (3 tests), native Edge 158 (2 tests), Firefox 159 (2-profile smoke). Bidirectional Local across an apex and subdomain and bidirectional Global. Same-origin reload preserved history.                                                                    | PASS, one machine        |
| Mixed 0.8.0 and 0.8.1                                                                               | Exact archives in native Chrome, matching worker digest. Global and ACK work in both directions. Local stays separate and same-ID upgrade preserves the prior subdomain history without replaying it.                                                                      | PASS, one machine        |
| Controlled connection recovery                                                                      | Default Chromium E2E 9 passed, 22 opt-in scenarios skipped. Exact Chrome fixture 4 passed covering 100 messages, duplicates, signaling socket interruption, browser offline/online, simulated browser freeze, history failures and notification deduplication.             | PASS, controlled fixture |
| Controlled TURN                                                                                     | Exact Chrome with local coturn. Relay-only plus 45 ms per direction, every thirteenth datagram dropped and signaling reconnect. Reconnection reached chat ready in 3.663 s. A normal ICE policy also delivered via TURN after the fixture suppressed 12 direct candidates. | PASS, controlled fixture |
| Lint, TypeScript, unit/integration, production archive verification and production dependency audit | 24 unit/integration cases passed. All three archives passed manifest, bytes and production endpoint checks. The dependency audit reported no known vulnerabilities.                                                                                                        | PASS                     |
| Physical test matrix                                                                                | Same Wi-Fi on two machines, separate networks, hotspot, restrictive NAT, OS sleep/wake, physical network switching and live managed relay.                                                                                                                                 | BLOCKED                  |

The first native Edge run passed its message and history assertions but timed out closing a browser context. The final isolated run loaded the extracted release ZIP and passed both tests after removing a duplicate navigation and closing the test page before closing its browser profile.

Final ZIP SHA-256 digests:

- Chrome and Edge `4f8ac5cfd4f366b3313eea86a609c25f64599c05aa56a7b85b4721b0234ddac7`
- Firefox `ff553ae314a6affb1c14c57ad2e8b3364e359f234304d187e9e38cbf4fb81667`

The local `.output/` directory contains build and validation logs, the original GitHub 0.8.0 artifacts and the final test ZIPs. `.output/live/` contains the real-internet runs. `lifecycle-final.log`, `turn-fallback-final.log` and `turn-impairment-final.log` record controlled tests.

## Production gate

**NO-GO.** The physical acceptance matrix still needs two machines, same Wi-Fi and separate internet, hotspot and restrictive NAT, physical sleep/wake, actual network switching and a managed relay trial if direct ICE fails. Browser offline mode and a local relay fixture cover separate, narrower scenarios.

For physical acceptance, load the exact 0.8.1 ZIP on each machine using separate profiles. Start on one HTTPS apex and an HTTPS subdomain of the same registrable domain. Send a distinct message in each direction and verify one copy and an ACK on each sender. Repeat in Global and after changing networks or resuming a sleeping device. Collect the opt-in diagnostics from each machine when a step fails. Do not paste raw WebRTC dumps or profile exports.
