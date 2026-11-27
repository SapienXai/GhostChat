# Transition from GhostChat 0.6.4 to 0.7.0

GhostChat 0.6.4 uses JSONR and unversioned wire room IDs. GhostChat 0.7.0 uses validated JSON and v2 room IDs for both Local and Global. People who want to chat together need the same protocol generation. An empty v2 room can also mean that there are no peers on the site. The widget reports the state it can observe, such as waiting for a peer.

## Rollout

1. Keep the published update manifest on 0.6.4 while testing. Record ZIP hashes and the candidate commit in the certification report.
2. Complete the [manual acceptance checklist](./CERTIFICATION_0.7.0.md#manual-acceptance) with the exact packages. Verify two 0.6.4 profiles, one profile of each version, and two 0.7.0 profiles. Include a same-ID upgrade with history on two origins. Preserve the disposable profiles until the rollback check is complete.
3. After production approval, start with a small cohort whose existing chat partners can update together. Verify Local and Global participation, migration, reconnect and delivery before wider distribution. Put the same-version requirement in release and store notes. Suggested copy follows.

   > GhostChat 0.7.0 changes how browsers connect. Update together with the people you chat with. After updating, reopen the sites where you used GhostChat so it can import their existing history.

4. Expand only after the cohort confirms stable connections and retained data. Coordinate the Chrome, Edge and Firefox rollout windows and verify the installed version in each channel. Update public metadata and production artifacts as documented in the [release checklist](./RELEASE_CHECKLIST.md).

## Hold and rollback

Pause wider rollout if upgraded profiles cannot read prior history, confirmed messages disappear after restart, cross-network connectivity regresses, or same-version peers cannot reconnect. Capture the installed versions, artifact hashes, exact setup, and timestamps with redacted diagnostics.

For unpacked acceptance, retain the original path and browser profile and reload the 0.6.4 package. Avoid uninstalling the extension or clearing site and extension storage. A signed release rollback depends on what the browser and store accept. Use an approved replacement build if that channel rejects a version downgrade.

0.6.4 reads the previous page-origin history. 0.7.0 imports a copy into extension-owned IndexedDB and leaves legacy keys intact. Messages and reactions written only by 0.7.0 will be absent while running 0.6.4. Retain the browser profile to preserve the v2 database for a later 0.7.0 installation under the same extension ID. Legacy chat partners remain on their own rooms throughout the transition.
