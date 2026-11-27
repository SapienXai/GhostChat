# GhostChat release checklist

1. Use the recorded Node and pnpm versions, install the frozen lockfile and run the test commands in [TESTING.md](./TESTING.md).
2. Verify each browser ZIP using `pnpm release:verify-local`. Record the runtime commit and hosted CI link, download the three hosted candidate ZIPs and compare them byte for byte with the tested local packages. Complete the exact upgrade, mesh and 60-minute final soak from [TESTING.md](./TESTING.md). Repeat affected runtime tests after a package change.
3. Keep `public/update.json` on the currently published release while preparing a candidate. It must contain `version`, `downloadUrl`, all three `downloads` entries and `notesUrl`.
4. Record engineering readiness, [owner acceptance](./CERTIFICATION_0.7.0.md#manual-acceptance) and production readiness. Confirm the [protocol transition and rollback plan](./PROTOCOL_TRANSITION.md). Obtain explicit approval for merging master, publishing or submitting to a store.
5. When production is approved, commit the intended production metadata and confirm that clean `master` matches `origin/master`. Run `pnpm release:publish --publish v<version>` and then `pnpm release:verify`. Report the ZIP checksums, browser verification, release URLs and HTTP statuses. Manual release workflow dispatch prepares artifacts from master.
