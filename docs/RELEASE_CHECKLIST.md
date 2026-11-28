# GhostChat release checklist

## Candidate and approval

1. Install the frozen lockfile with the recorded Node and pnpm versions. Run the checks in [TESTING.md](./TESTING.md) and verify the three ZIPs with `pnpm release:verify-local`. Compare them byte for byte with the hosted CI artifacts. Repeat affected checks if executable content, manifests or build inputs change.
2. Record engineering, owner acceptance and production readiness. Complete the [owner gates](./CERTIFICATION_0.7.0.md#manual-acceptance) and agree on the [protocol transition and rollback](./PROTOCOL_TRANSITION.md). Master merge, public release and any store submission require explicit approval.
3. Preserve all three [0.6.4 downloads](https://github.com/SapienXai/GhostChat/releases/tag/v0.6.4) and their hashes. Confirm public `master/public/update.json` and GitHub Latest both still point to 0.6.4. Compare current remote refs with the approved source before acting.

## Stage and publish 0.7.0

The existing `pnpm release:publish` script requires 0.7.0 metadata on synchronized master before it builds and uploads. That order can advertise ZIPs before they exist. Use the staged procedure below for 0.7.0. The manual GitHub Actions release workflow builds artifacts from master. Draft creation, publication, metadata promotion and Latest selection are explicit steps.

1. **Approved merge.** Merge the certified source with `public/update.json` still on 0.6.4. From the exact merged master, create a staging branch and commit just the proposed metadata: `version`, Chrome `downloadUrl`, all three `downloads` and `notesUrl`. The URLs must point to the matching `v0.7.0` GitHub release and ZIP filenames. Run `pnpm release:build-all` and `pnpm release:verify-local`. Compare every archive entry and the manifests against the [revised candidate](./CERTIFICATION_0.7.0.md#acceptance-manifest) and the [rehearsed hashes](./CERTIFICATION_0.7.0.md#release-preflight), and record the newly built checksums. Confirm the staging commit's parent is the current remote master.
2. **Approved release staging.** Push only that staging branch so GitHub can resolve the exact commit. From the root of the verified staging checkout, create the draft and upload the three ZIPs. Use the resulting tag only for that exact staged commit.

   ```sh
   staged_sha=$(git rev-parse HEAD)
   git push origin HEAD:refs/heads/codex/ghostchat-v0.7.0-publication
   gh release create v0.7.0 \
     .output/ghost-chat-0.7.0-chrome.zip \
     .output/ghost-chat-0.7.0-edge.zip \
     .output/ghost-chat-0.7.0-firefox.zip \
     --draft --latest=false --target "$staged_sha" \
     --title "GhostChat 0.7.0" --notes-file docs/RELEASE_NOTES_0.7.0.md \
     --repo SapienXai/GhostChat
   ```

   Inspect the draft with `gh release view v0.7.0 --json isDraft,targetCommitish,assets --repo SapienXai/GhostChat`. Confirm the target and exactly three matching asset names, sizes and SHA-256 digests. If digest metadata is absent, download the draft attachments with publisher credentials and compare their hashes before proceeding. Use [GitHub's draft release procedure](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository).

3. **Publish as non-Latest.** Run `gh release edit v0.7.0 --draft=false --latest=false --repo SapienXai/GhostChat`. Confirm the public tag resolves to the staged commit. With unauthenticated requests, download all three ZIPs, compare their SHA-256 against the staged ZIPs, verify the notes page and check that all 0.6.4 URLs still work. Verify `gh api repos/SapienXai/GhostChat/releases/latest --jq .tag_name` still returns `v0.6.4`. Stop the cutover if any asset, tag or Latest check fails.
4. **Promote metadata after the downloads work.** Recheck the staging commit's parent against remote master. From the verified staging checkout run `git push origin "$staged_sha:refs/heads/master"` as a fast-forward. If master moved or the push is rejected, pause and reconcile the tag/build before promotion. Verify the newly served raw master JSON, including plausible propagation delays. Run `pnpm release:verify` in the staged checkout and independently verify version and SHA-256 from the public ZIPs. Confirm the [download page](https://sapienx.app/ghostchat/) and the installed 0.6.4 Options link point to working 0.7.0 ZIPs.
5. **Set Latest when ready to announce.** Run `gh release edit v0.7.0 --latest=true --repo SapienXai/GhostChat`. Verify the public Latest API, notes, metadata and all six current and previous browser assets. Install the public packages in disposable profiles and repeat the approved cohort smoke on the actual channel. Record the tag, commit, checksums and observed installation versions with the results. Keep signed-store rollout and verification as a separate approved step.

The options checker can use GitHub Latest when the raw metadata endpoints return unsuccessful HTTP responses. In the local browser rehearsal, early Latest promotion advertised 0.7.0 during that outage. Publishing as non-Latest and verifying the downloads first preserves the order above. See the [CLI create and edit documentation](https://cli.github.com/manual/gh_release_create) and [Latest API](https://docs.github.com/en/rest/releases/releases#get-the-latest-release).

## Distribution and rollback

| Channel                           | Verified path and remaining work                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub ZIPs                       | Public 0.6.4 release notes and all three assets returned HTTP 200. The authenticated GitHub account had repository push and admin access during preflight. The 0.7.0 ZIPs are manual installations. Use the same absolute unpacked path and profile to preserve the Chromium ID and data. The Chrome/Edge manifests carry no fixed key or update URL.                                                             |
| Project website                   | Normal page rendering follows GitHub master metadata. When that fetch is unavailable, the static fallback serves 0.5.9 ZIPs. Coordinate with the website owner before using the website as an outage fallback or announcing it as a 0.7.0 download source under degraded conditions. The verified GitHub release is the canonical link.                                                                           |
| Chrome Web Store and Edge Add-ons | An official listing ID and authorized publisher dashboard were unavailable. Confirm both in the intended channel before any submission, and verify a same-ID install and upgrade. Use the existing [Chrome item](https://developer.chrome.com/docs/webstore/using-api) or [Edge extension listing](https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/update-extension) workflow once authorized. |
| Firefox                           | The package declares `ghostchat@sapienx.app`. The GitHub ZIP was tested as a temporary add-on. Verify the exact ID and publisher account before choosing AMO or signed self-distribution. Ordinary Firefox Release distribution requires [Mozilla signing](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/).                                                               |

If the rollout must stop, reselect v0.6.4 as Latest and confirm the public API. Then revert the metadata-only commit through the authorized master workflow. Verify raw metadata, installed Options and all previous download URLs. Retain the packages, release tags and browser data for the [manual rollback and recovery](./PROTOCOL_TRANSITION.md#hold-and-rollback). Stopping the announcement leaves installed versions in place. The existing 0.7.0 public release or store queue may need an additional owner-approved action after reviewing distribution state.

For an approved store rollout, verify the channel's own recovery mechanism in advance. [Chrome Web Store rollback](https://developer.chrome.com/docs/webstore/rollback) and [AMO rollback](https://extensionworkshop.com/documentation/publish/version-rollback/) use a higher version for eligible prior content. Edge updates require a higher package version and the channel's submission workflow. Record approval, stable listing ID, signing, review, update and recovery evidence for every store used.
