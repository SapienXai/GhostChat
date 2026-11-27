# Privacy and security

A site's path, query string, fragment, title, description, favicon and social links stay in local UI context. A domain-room message carries metadata derived from the selected room. With “Share site activity in Global” enabled in options, GhostChat shares the origin for discovery and copies your new domain-room sends into Global. The setting defaults to off. Global sends are explicit and omit site context while the setting is off. Text intentionally entered by a user is shared as composed.

Wallet detection observes an allowlisted provider name from the page. The page can misreport it. The extension performs no provider RPCs or account, signature or transaction requests. Wallet presence, HTTPS, a recognized domain and a contract-looking string are neutral context in the risk panel. Site-risk signals are heuristics. A page may block the wallet observation script with its policy.

Peer messages pass through byte, shape, timestamp and sender checks. Remote Markdown images appear as links until opened by the user. Shared inline raster attachments render directly. Notification previews use an extension icon and the site's hostname. The notification click activates the original tab while that tab exists.

The manifest requests storage for profile and state, notifications for message alerts and tabs for matching the focused site's origin and opening the notification source. It injects the widget on supported HTTPS pages. Extension messaging validates the sender and derives history's origin scope from the sender URL. The open Shadow DOM isolates styling. A host page can still manipulate its DOM and observe content rendered there.

Peers and signaling infrastructure may learn network addresses and room participation. User display names, peer-reported site statistics and relayed history have limited provenance. Rate limits constrain floods per peer; rotating identities and abuse across a public room remain possible.
