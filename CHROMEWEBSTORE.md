# GhostChat on the Chrome Web Store

Updated December 3, 2026.

GhostChat lets people talk with other visitors on the same website, in a global lobby, or in a public Nearby room. Open the ghost launcher on a website and choose a conversation. Nearby lets people browse active public rooms, choose a place manually, or request a one-time location lookup.

- [Existing public listing](https://chromewebstore.google.com/detail/ghostchat/ajlbohelejeleednjlbbedkicdacnjfl)
- [Privacy policy](https://ghostchat.sapienx.app/privacy-policy/)
- [Support](https://github.com/SapienXai/GhostChat/issues)
- Packaged 128 × 128 icon at `public/icons/icon-128.png`. Keep the imagery on the existing listing for this update.

| Access | Purpose |
| --- | --- |
| Storage | Save preferences, profile, chat history and short-lived Nearby session data. Profile preferences can sync through the browser. |
| Notifications | Show desktop chat notifications when enabled. |
| Tabs | Route room actions and validate the tab that hosts the chat widget. |
| Geolocation, optional | Find approximate Nearby channels after an explicit request. Exact coordinates are processed locally. |
| HTTPS content scripts | Render the launcher and enable site chat for the current website. |
| `https://sapienx.app/*` | Retrieve the application's published update metadata. |

Peers and signaling services can see network addresses and room participation. Optional relay fallback for Website and Global chat encrypts message content for its recipients. Nearby uses public rooms. Operators and participants can see and retain area codes, public messages, nicknames and channel-specific identities.

## 0.12.1

Nearby restores the messages observed in the current browser session when a user rejoins the same channel. Nearby discovery ranks conversations by recent writers and lists check-ins separately. Discover features CoinCollect and QuestLayer with their site icons. Text fields show a softer focus treatment.
