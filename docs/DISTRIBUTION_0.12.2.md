# GhostChat distribution and release decision

Checked 2026-12-04 (Europe/Istanbul). The release decision remains **NO-GO pending physical acceptance and owner approval**.

| Channel | Verified public state |
| --- | --- |
| [Chrome Web Store](https://chromewebstore.google.com/detail/ghostchat/ajlbohelejeleednjlbbedkicdacnjfl) | 0.12.1. Existing listing ID `ajlbohelejeleednjlbbedkicdacnjfl`. |
| [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/search/GhostChat) | Public listing ID and published version unverified. Resolve the existing listing in Partner Center before submission. The website’s Edge ZIP is an independently verified manual package. |
| [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/ghostchat/) | 0.12.1. Existing GUID `ghostchat@sapienx.app`. |
| [GitHub Latest](https://github.com/SapienXai/GhostChat/releases/latest) | v0.8.0 with three ZIPs. No published v0.12.1 or v0.12.2. |
| [Public updater](https://raw.githubusercontent.com/SapienXai/GhostChat/master/public/update.json) | 0.8.0, with browser-specific GitHub v0.8.0 links. |
| [GhostChat website](https://ghostchat.sapienx.app/) | Chrome, Edge and Firefox manual ZIPs serve 0.12.1. Each SHA-256 matches exact master CI run 47061214018. |
| In-extension update control | Checks Chrome runtime and the raw updater, with GitHub Latest as a fallback for a failed raw fetch. Offers only a version greater than the installed one. Older manual installs will not be offered 0.12.1 while their sources advertise 0.8.0. |

## Approved 0.12.2 path

1. Obtain physical acceptance and the owner’s release approval. Recheck the approved master commit and its CI. Use the Chrome, Edge and Firefox archives attested to that commit. Repeat the relevant smoke checks if the files differ from the accepted bytes.
2. Stage a GitHub v0.12.2 release with the verified builds, verify all asset digests and publish the release as non-Latest. Verify each anonymous public download resolves, has the correct manifest version and matches the approved hash.
3. Update the raw updater in a metadata-only change and deploy the website’s ZIPs, links and release text as one coordinated cutover. Verify both web paths before promoting GitHub Latest. Keep previous working links during the cutover.
4. Submit the matched Chrome and Firefox packages, including the AMO reproducible source, only after store approval. Resolve the Edge listing first. Verify public signed installs and same-listing upgrades after stores publish. This is a post-publication check. Pre-release mixed testing is on Store 0.12.1 and the unpacked candidate.
5. Keep the previously verified 0.12.1 ZIPs and their GitHub and site references for rollback. Restore the last verified metadata and links if the release fails. Existing signed installs recover through the respective store rollback or a higher-version corrective package. Preserve extension identities and profile data.

## Separately approved 0.12.1 synchronization

Use this if 0.12.2 physical acceptance stays blocked and the owner approves the distribution-only change.

1. Use `bf3125ceb05e196be9f7bf16f7a5c67af650ac5a`, the historical 0.12.1 master build. Reuse the original verified 0.12.1 ZIPs from [master CI 47061214018](https://github.com/SapienXai/GhostChat/actions/runs/47061214018). They match the existing website downloads. The GitHub tag targets that exact source.
2. Stage a v0.12.1 draft, verify the three digests, publish as non-Latest, and verify all three anonymous download URLs and the release notes. Do not promote the metadata while any URL fails.
3. Apply the prepared `update-0.12.1.pending.json` to master with separately approved metadata-only authority, then promote GitHub Latest. The engineering package version on master can remain ahead of the public updater. Verify all public channels and cold-start the in-extension update check on an older manual install and an existing 0.12.1 install. The existing website links already serve the verified bytes.
4. Retain the previous updater JSON and v0.8.0 assets. Revert the metadata-only change and restore Latest if the distribution cutover needs to be reversed. This plan does not require another Store submission. The Edge listing remains an independent verification item.
