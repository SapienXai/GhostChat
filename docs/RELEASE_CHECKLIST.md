# GhostChat release checklist

1. Use the recorded Node and pnpm versions, install the frozen lockfile and run the test commands in [TESTING.md](./TESTING.md).
2. Verify each browser ZIP using `pnpm release:verify-local`. Record the commit, hashes and hosted CI link. Complete the [certification gates and manual acceptance](./CERTIFICATION_0.7.0.md) and approve the [protocol transition](./PROTOCOL_TRANSITION.md) before production.
3. Keep `public/update.json` on the currently published release while preparing a candidate. It must contain `version`, `downloadUrl`, all three `downloads` entries and `notesUrl`.
4. After explicit production approval, commit the intended production metadata and confirm that clean `master` matches `origin/master`. Run `pnpm release:publish --publish v<version>` and then `pnpm release:verify`. Store submissions require their own approval.
5. Report the ZIP checksums, browser verification, release URLs and HTTP statuses. Manual GitHub workflow dispatch prepares artifacts from master.
