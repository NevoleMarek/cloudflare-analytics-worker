# Verify a local release

Use a clean checkout of the reviewed main commit. The root [package.json](package.json) is private and its version is the single source for the archive name and version. Keep Bun 1.5.0, Node.js 24 and tar on your PATH.

```bash
bun ci --ignore-scripts
bun run build
bun run test
bun run check:release
```

The last command builds twice with `bun pm pack`, compares the bytes by SHA-256, checks the file list and notices, and installs the archive in an isolated project. It needs public npm registry access. It checks the resolved dependencies against `bun.lock` before using both entry points in Node, Bun, TypeScript and a Worker dry run. Investigate dependency drift before changing the lock or notices.

For a quick local build, `bun run release` writes the archive and its `.sha256` file to `.local/release/`. Verify the matching pair from that directory with `shasum -a 256 -c cloudflare-analytics-worker-*.tgz.sha256`. These commands do not publish or deploy anything.

The archive is a server library and plan generator. Use the [repository](README.md) for the Worker template, D1 migrations and Swift package. The [archive guide](scripts/package-README.md) links to a reviewed template revision. Check those links against the schema and authentication contract when preparing a new version.

## Publishing separately

After the Swift and Worker checks pass on the reviewed commit, use its full three-component semantic version for the SwiftPM tag, archive and checksum. Attach only the matching verified assets to that release. Never move a published tag or replace an existing version. Make corrections in a new version.
