# Architecture

The WXT content entry mounts the GhostChat widget and its Remesh domains in an open Shadow DOM. The background entry owns history persistence and browser notifications. The options page edits the profile, theme, notification and sharing preferences in extension sync storage.

| Responsibility | Owner |
| --- | --- |
| Room selection and identifiers | `src/utils/roomRouting.ts`, ChatRoom domain |
| Signaling socket and backoff | `SocketSignaling`, shared by both rooms within a top-level tab |
| WebRTC and ICE ordering | `Peer`, scoped Artico instances |
| Wire validation, identity binding, delivery | `RoomTransport` and `src/domain/protocol` |
| Local messages and presence | ChatRoom and MessageList Remesh domains |
| Global messages, site reports and discovery | VirtualRoom, siteStats and existing discovery views |
| Simulated characters | Header's simulated-presence module with separate bot and AI data |
| Persistence and browser notifications | Background entry, `historyStore`, storage externs |
| Local Web3 context and site risk signals | `detectWeb3Context`, wallet provider observation and `getRiskAssessment` |

People counted by the header are profiles observed in the selected room. Simulated bots and AI remain in the presence panel with their own counts and statuses. A simulation can be reproduced by supplying a random number source to its state generator. Discovery continues to use curated projects, reported activity, and distinct message timestamps.

The per-tab socket stays active while a signed-in widget is closed so notifications and Danmaku can receive messages. Room session caps bound mesh expansion. The widget unmounts its open panel when closed, and the content script releases rooms on page hide and rejoins on back-forward cache restoration.
