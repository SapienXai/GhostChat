# Network protocol v2

GhostChat uses Artico for WebRTC data channels and the existing public Artico WebSocket service for negotiation. There are two active room handles per configured tab: the selected domain chat and the virtual room that carries Global chat and optional discovery data. Room IDs are versioned at the transport boundary. 0.6.x used JSONR and different wire room IDs. Both participants need 0.7.0 for live interoperability. Existing local room IDs and migrated history continue to work.

An Artico handshake makes signaling available. Joining creates a room handle. A room's peer event means a data channel opened. Acknowledgement is a separate application packet tied to a particular outbound packet and expected peer.

A v2 JSON envelope carries a random packet ID and one schema-validated message. Delivery confirmations for text retry the same packet within the original room and target set. Receivers acknowledge repeated copies without emitting the same packet twice. The application also deduplicates by message ID. “Received by a peer” confirms an acknowledgement from at least one intended peer. “Local only” means the message was accepted locally without a ready target. “Delivery unconfirmed” covers interrupted or unanswered attempts. Room switches cancel outstanding attempts. Rejoining can recover recent messages through history exchange.

Signaling uses bounded ICE queues and jittered reconnect delays. The data channel accepts up to 256 KiB per packet, 400 incoming packets and 4 MiB per peer in ten seconds, up to 32 sessions per room and 32 pending text confirmations. History is segmented and validated. Peer identity is tied to the transport ID and first declared profile ID per connection. Display names and relayed legacy authorship remain peer assertions. There is no relay delivery guarantee or verified account identity.

Default ICE uses public STUN. Restrictive NAT, corporate firewall and cross-network cases require additional verification. TURN would require a suitable relay and short-lived credentials obtained at runtime. Packaging includes no TURN credentials.
