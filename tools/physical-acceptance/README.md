# Physical acceptance kit

Build from the exact commit to be tested with Node.js and pnpm versions pinned by the repository.

```sh
pnpm install --frozen-lockfile
pnpm release:build-all
pnpm release:verify-local
pnpm test:acceptance-kit
pnpm release:prepare-extras
```

Open `START.html` in the resulting `.output/GhostChat-<version>-Physical-Acceptance.zip`. The kit includes the verified Chrome ZIP and its unpacked files, an independent companion extension, and the commit and package hash. The companion source lives outside WXT's build and the extras script excludes it from the Firefox review source. Store submission uses the three browser ZIPs and, for AMO, the separate Firefox review source.

## Traffic boundaries

The coordinator generates a 128-bit invitation for each run. The full invitation appears in a dedicated synthetic registrable domain. Apex and its app subdomain intentionally enter the same Website room. A different invite or the Different website option enters a different registrable domain. The browser debugger fulfills the local fixture in its own tab before the tab contacts any public web host. GhostChat in that tab still uses its usual signaling and transport.

Each participant explicitly opens the fixture, confirms the ordinary-message check, and starts the bounded batch in the companion. The runner verifies the top-level URL and locally served marker and checks the exact Website composer label, focus and fixed probe text immediately before pressing Enter. Global and switched Website rooms are ineligible. The companion never approves GhostChat relay participation. The users grant that scope in GhostChat settings when exercising fallback. The optional signaling impairment is browser-session scoped to the runner's tab and Artico hostname.

The comparison operates on local files. The export includes a shortened hash of the invitation for matching, the reported installation source and delivery measurements. Keep the invitation private, generate a new one for each run and close the test tabs at the end.
