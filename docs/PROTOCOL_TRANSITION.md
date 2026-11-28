# Transition from GhostChat 0.6.4 to 0.7.0

GhostChat 0.6.4 uses JSONR and unversioned wire room IDs. GhostChat 0.7.0 uses validated JSON and v2 room IDs for both Local and Global. People who want to chat together need the same protocol generation. An empty v2 room can also mean that there are no peers on the site. The widget reports the state it can observe, such as waiting for a peer.

The published 0.6.4 Chrome ZIP and the exact 0.7.0 candidate passed three independent same-ID upgrade and rollback runs. Both source origins imported their legacy history. The v2-only message and reaction were still available after a second upgrade. Separate mixed-version profiles exchanged messages with their own rooms and confirmed isolation in both Local and Global. See the [candidate evidence](./CERTIFICATION_0.7.0.md#upgrade-and-migration).

## Rollout

1. Keep the published update manifest on 0.6.4 while testing. Record ZIP hashes and the candidate commit in the certification report.
2. Complete the [manual acceptance checklist](./CERTIFICATION_0.7.0.md#manual-acceptance) with the exact packages. Check the signed installation path during an approved pilot and retain the disposable profiles through rollback. The three tested upgrades used unpacked browser profiles.
3. After production approval, start with a small cohort whose existing chat partners can update together. Verify Local and Global participation, migration, reconnect and delivery before wider distribution. Put the same-version requirement in release and store notes. Suggested copy follows.

   > GhostChat 0.7.0 changes how browsers connect. Update together with the people you chat with. After updating, reopen the sites where you used GhostChat so it can import their existing history.

4. Expand only after the cohort confirms stable connections and retained data. Coordinate the Chrome, Edge and Firefox rollout windows and verify the installed version in each channel. Verify all new GitHub ZIPs before advancing public metadata, then update GitHub Latest as documented in the [release checklist](./RELEASE_CHECKLIST.md).

## Hold and rollback

Pause wider rollout if upgraded profiles cannot read prior history, confirmed messages disappear after restart, cross-network connectivity regresses, or same-version peers cannot reconnect. Capture the installed versions, artifact hashes, exact setup, and timestamps with redacted diagnostics.

To stop the public announcement, restore 0.6.4 as GitHub Latest and revert the metadata-only commit. Verify the previous downloads continue to work. This changes update discovery while leaving installed versions in place.

For an unpacked rollback, retain the original path, extension identity and browser profile and reload the verified 0.6.4 package. Keep site and extension storage, and expect 0.6.4 and 0.7.0 peers to remain in separate rooms. Signed-store recovery follows the [rules for the installed channel](./RELEASE_CHECKLIST.md#distribution-and-rollback) and requires separate verification.

0.6.4 reads the previous page-origin history. 0.7.0 imports a copy into extension-owned IndexedDB and leaves legacy keys intact. Messages and reactions written only by 0.7.0 will be absent while running 0.6.4. Retain the browser profile to preserve the v2 database for a later 0.7.0 installation under the same extension ID. Legacy chat partners remain on their own rooms throughout the transition.

## Direct 0.6.4 to 0.8.0 transition

The [0.8.0 final-polish evidence](./PRODUCT_EXPERIENCE_0.8.0.md#final-polish-candidate) records the separately tested candidate and exact packages. The recommended cohort can upgrade directly from 0.6.4 after approval. The 0.7.0 candidate remains the v2 recovery reference. 0.7.0 and 0.8.0 share v2 rooms and acknowledgements. 0.6.x stays in separate Local and Global rooms.

Local room IDs use a normalized hostname. The origin of the visited page determines the history and migration storage key. A different scheme or port can therefore have its own history even when it routes to the same Local chat. Reopen the original origins to import their legacy records. Keep the original extension identity and profile through an unpacked rollback and re-upgrade. Follow the [0.8.0 upgrade instructions](./RELEASE_NOTES_0.8.0.md#upgrading-from-064) and retain evidence for any signed-channel acceptance separately.
