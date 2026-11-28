# GhostChat 0.8.0 release notes

GhostChat opens a chat room for the site you’re visiting. The panel keeps Local and Global chat within reach and gives room discovery its own tab. Chat history groups nearby messages from the same person. Replies and reactions stay available from each message, and the composer grows as you write.

Quiet rooms show what GhostChat knows about the connection and offer a relevant next action. A conversation starter goes into your draft. You can edit it and decide when to send. The draft follows its own room while the page stays open. Simulated bots and AI appear in separately labeled sections and never count as human peers.

An outgoing confirmation means at least one peer accepted that message. A pending indicator, Local only, and Delivery unconfirmed describe the other send states. Long conversations keep their history and load visible messages as you scroll.

## Upgrading from 0.6.4

1. Coordinate the update with people you chat with. 0.8.0 uses the same v2 wire protocol as 0.7.0. The 0.6.x and v2 generations use separate Local and Global rooms.
2. For a manually loaded Chromium package, keep the same browser profile and the same absolute unpacked directory. Reload the extension after replacing the package contents. Keep an exact copy of the previous archive and a recoverable copy of the profile before attempting the upgrade.
3. Reopen each site where you used GhostChat so its history can be imported. Confirm the profile, avatar, settings and history before joining a peer on v2.

Local routing uses the normalized hostname. Storage and migration use the site’s origin, which also includes its scheme and port. Global activity sharing is opt-in.

For an unpacked rollback, restore the exact previous package at the same directory and keep browser and extension storage intact. 0.6.4 shows legacy history during rollback. Reinstalling the v2 package with the same extension identity makes retained v2 history available again. Signed-store servicing follows the rules of the installed channel. See [protocol transition and recovery](./PROTOCOL_TRANSITION.md).
