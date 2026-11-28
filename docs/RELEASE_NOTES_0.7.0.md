# GhostChat 0.7.0

GhostChat 0.7.0 improves connection recovery, preserves chat history through an upgrade and makes message delivery status clearer. Danmaku now releases finished overlays and stops playback when disabled. Long site names no longer push the composer outside the chat panel.

## Upgrade together

0.7.0 changes the chat protocol for both Local and Global. People on 0.6.4 and 0.7.0 are in separate rooms. Coordinate the upgrade with the people you chat with, then reopen the sites where you previously used GhostChat so it can import existing history. Keep your browser profile and install over the same extension identity. If you loaded GhostChat unpacked in Chrome or Edge, reuse the exact unpacked directory and reload the extension.

GhostChat preserves old history so it can be read again with 0.6.4. Messages and reactions created only in 0.7.0 may be missing while you run 0.6.4. Keep the same browser profile and extension identity so the newer history can be opened again on re-upgrade.

## Rooms and delivery

- Local rooms are scoped to the current site origin. Cross-site discovery and Global participation use the relevant opt-in. Shared site metadata uses the origin (scheme, host and port) and omits page paths, query strings and fragments.
- The presence panel lists people, simulated bots and simulated AI separately. Site Signals are contextual. A detected wallet provider carries zero scoring weight.
- **Received by a peer** means at least one peer's GhostChat instance accepted the message. It does not confirm receipt by everyone, a read receipt or durable storage. Messages may stay unconfirmed when peers are unavailable.
- Controlled tests covered full exchange in rooms with up to 33 total participants (32 remote peers per participant). At 34 participants, the configured connection limit bounded reachability. Actual reachability depends on participants' networks.

The GitHub ZIPs are manual installation builds for Chrome, Edge and Firefox. Browser-store updates and recovery follow the rules of the channel that supplied your extension.
