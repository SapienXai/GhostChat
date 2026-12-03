# GhostChat design system

GhostChat uses a restrained violet accent over ink-toned neutrals. Website, Global, Nearby and Settings share color, shape, text and control conventions. The launcher retains GhostChat’s original round silhouette, animated ghost video, rainbow ring and lime unread effect from `8a20839`. These are fixed brand assets.

## Surfaces and color

| Purpose                               | Light                 | Dark                  |
| ------------------------------------- | --------------------- | --------------------- |
| Canvas and chat timeline              | `#eeedf3`             | `#17141e`             |
| Toolbar and primary surface           | `#fbfaff`             | `#201c29`             |
| Raised controls and incoming messages | `#ffffff`             | `#292433`             |
| Primary text                          | `#201b2b`             | `#f5effb`             |
| Secondary text                        | `#625a71`             | `#beb3cd`             |
| Border                                | `#ded9e7`             | `#3b3348`             |
| Accent and focus                      | `#563c95` / `#7255b5` | `#d2bafa` / `#c4a9f5` |
| Own message                           | `#ece3fb`             | `#3c2d53`             |

The CSS variables and shared component rules live in `src/assets/styles/tailwind.css`. The widget’s shadow root contains its layout and styles. The existing system font, Lucide icon vocabulary and Radix overlays keep the extension self-contained. The panel has a 16px radius. Fields and inline controls use 8–12px corners. Chrome, Edge and Firefox use a local font stack without external fetches.

## Interaction conventions

- Use labeled Website and Global tabs for explicit scope changes. Nearby and Discover share the same tab strip. Nearby renders within the panel in a separate extension-owned document. Narrow widgets prioritize the destination labels. Tabs support arrow keys, Home and End.
- The launcher handles mouse, touch and pen through pointer capture. Alt plus the arrow keys moves it. The panel has thin grips on the free side and vertical edge. The grips support pointer, touch and arrow-key resizing. Position, width and height preferences survive reload. A smaller viewport constrains the panel to the available space while keeping those preferences.
- The existing grouped timeline and virtualization remain in place. Date changes separate groups. Explicit room switches remember the visible anchor for the current widget session. New arrivals stay below the reading position and appear in the Latest messages control. Drafts stay keyed to their originating scope.
- New messages receive a short opacity transition, panel open and close animate transform and opacity, and routine controls use 150ms transitions. Reduced motion removes these transitions. The launcher plays its packaged video and rotates the ring as a composited transform when the tab is visible. Reduced motion shows the original ghost and ring without continuous motion.
- Nearby has optional one-time location, a single city and country search, favorites and recent manual selections. The public-sharing disclosure appears before the room controls, and an explicit city choice joins its wide region directly. Room settings contain area size, nickname and saving a place. Favorites and recents stay in extension-local storage. When the last joined view leaves, its relay subscription closes and up to 120 observed messages stay in extension session memory for each of the four most recent exact channels. Rejoining an exact channel restores its transcript. Nearby displays live activity, and publication means acceptance by a public server. Website and Global receipts are peer-verified.
- Nearby discovers wide, metro and city rooms from signed public events in a ten-minute activity window. Conversations ranks rooms by distinct writers. Recent check-ins shows rooms with observed check-ins and no recent messages. The counts are distinct identities observed in the sample. Selecting an activity result opens its exact channel. Browse places opens city search. A read-only scan samples up to six relays, reserving a matching connection for each coarse Near me area after one-time location permission. Results appear as events arrive, refresh becomes available after ten seconds, and live listening ends after 90 seconds or when its last viewer leaves. Refresh keeps the previous results visible as activity arrives.
- Settings groups Profile, Appearance, Chat & notifications, Privacy, Advanced and About. The existing room-specific consent and advanced Private Network remain available.
- Discover uses bundled project favicons and a neutral tile for rooms without a known icon. CoinCollect and QuestLayer use their site favicons. Other tiles use a public site favicon or DeFiLlama's protocol icon. Featured projects are editorial picks shown ahead of the activity-ranked list.

## Nearby geographic data

The bundled dataset contains 1,251 place entries across 218 country and territory labels. It derives from the public-domain Natural Earth 1:50m simple populated places dataset, tag 5.1.2 at `f1890d9f152c896d250a77557a5751a93d494776`. The bundle retains city and country labels and coordinates rounded to four decimals. The 0.11 preset coordinates take precedence where names match, preserving their channel selection. The extension-owned Nearby view uses the same offline data for activity labels and manual search. An unmatched channel shows its area code. The coordinate data represents public city reference points. Only the agreed geohash is shared when the user joins. [Source dataset](https://github.com/nvkelso/natural-earth-vector/blob/f1890d9f152c896d250a77557a5751a93d494776/geojson/ne_50m_populated_places_simple.geojson) · [Natural Earth terms](https://www.naturalearthdata.com/about/terms-of-use/)
