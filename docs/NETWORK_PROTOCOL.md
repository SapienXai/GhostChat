# Network protocol v2

GhostChat uses Artico for WebRTC data channels and the existing public Artico WebSocket service for negotiation. There are two active room handles per configured tab: the selected domain chat and the virtual room that carries Global chat and optional discovery data. Room IDs are versioned at the transport boundary. 0.6.x used JSONR and different wire room IDs. Both participants need 0.7.0 for live interoperability. Existing local room IDs and migrated history continue to work.

An Artico handshake makes signaling available. Joining creates a room handle. A peer event marks an open data channel. The transport reports peer readiness after the peer's first validated profile announcement. Online counts use accepted profiles and simulation is displayed separately. Transport state covers offline, connecting, signaling ready, room joined, peer ready, reconnecting and terminal room-open failure. The active scope controls the visible label.

A v2 JSON envelope carries a random packet ID and one schema-validated message. Delivery confirmations for text retry the same packet within the original room and target set. Repeated packets can obtain an ACK while application delivery is deduplicated. Reaction operation IDs also make packet retries idempotent within the bounded receiver cache. The application deduplicates chat records by message ID. “Received by a peer” confirms application acceptance by at least one intended peer. The ACK is sent before an IndexedDB commit and carries no persistence, read or all-peer guarantee. “Local only” means the message was accepted locally without a ready target. “Delivery unconfirmed” covers interrupted or unanswered attempts. Room switches cancel outstanding attempts.

Signaling uses bounded ICE queues and jittered reconnect delays. Each room can reopen independently with up to five attempts after an open error, unexpected close or loss of its last peer. Closing or switching the room cancels its timer and invalidates callbacks from the original handle. Negotiations expire after 15 seconds, closing the stalled peer and releasing its slot. ICE is applied in order once the remote description is set.

The data channel accepts up to 256 KiB per packet, 400 incoming packets and 4 MiB per peer in ten seconds, up to 32 remote sessions per room and 32 pending text confirmations. On a new Local peer connection, up to 200 recent messages in the active room can fill earlier gaps. Subsequent exchange uses the timestamp cursor. Batches are timestamp-sorted with an ID tie-break, capped at 64 messages and kept below the wire limit. Known message bodies are immutable. The receiver constrains history to the active room and drops relayed reaction lists. Reactions sent live are independent operations. Older gaps, conflicted authorship and reactions missed while offline can remain unresolved.

Peer identity is tied to the transport ID and first declared profile ID per connection. Display names and relayed authorship remain peer assertions. Controlled browser tests delivered all 1,056 directed messages at 33 participants including self. At 34 participants, the per-room cap held at 32 remote sessions and some directed messages did not arrive. See the [delivery matrix](./CERTIFICATION_0.7.0.md#all-to-all-delivery).

Default ICE uses public STUN. An authorized operator can set `ghostchat.turn.v1` in extension-local storage for a controlled test. The object accepts `urls`, `username`, `credential`, `expiresAt` (epoch milliseconds, at most 24 hours in the future) and `relayOnly` (boolean). New page contexts read this value and check expiry when opening each room. Refresh affected tabs after replacing or removing the test value. Relay-only restricts ICE to the configured relay for the life of that room. Invalid or expired configuration falls back to the default STUN setup. The setting stays out of sync storage, signaling payloads and packaged files. Extension-local storage should be treated as readable by the extension and browser profile operator. A production credential issuer, automatic renewal and revocation remain outside this candidate. Use [the testing instructions](./TESTING.md) for the controlled relay procedure and [the transition plan](./PROTOCOL_TRANSITION.md) for version rollout.

## Artico patch maintenance

`@rtco/client` is pinned to `0.3.2`. The frozen lock records both the npm tarball integrity and the patch hash for `patches/@rtco__client@0.3.2.patch`. Compare the published bundle and installed bundle after formatting both with the same Prettier version. The 735-line raw diff contains formatting from the generated bundle. The normalized review is in `.output/certification/rc-artico/behavior.diff`.

| Behavior | Reason |
| --- | --- |
| Serialize remote SDP and ICE with a bounded queue | Apply ICE once the description is set and keep pending work bounded. |
| Preserve polite offer handling and reject mismatched sessions in the GhostChat adapter | An overlapping or delayed offer cannot replace an already reserved session. |
| Close failed peers and give a transient disconnect five seconds | Brief network changes can recover. Failed connections release their slots. |
| Remove retired peers and ignore callbacks from earlier peers | Closing or replacing a connection keeps listeners and room maps consistent. |
| Guard stream metadata | An absent stream-ID mapping is handled without terminating peer processing. |
| Forward `rtcConfig` to room peers | Browser ICE policy and TURN settings are applied to the real peer connection. |

For an upstream bump, obtain the matching original package, compare each behavior against its source, regenerate the version-specific patch and review the lock change. Run the Artico and signaling unit cases plus controlled TURN and browser recovery. Upstream contributions can be based on the normalized behavior changes in separate upstream source commits.
