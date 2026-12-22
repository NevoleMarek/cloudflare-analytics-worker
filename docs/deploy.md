# Deploy a Worker

Use the [Deploy to Cloudflare button](../README.md) or configure a checkout manually. No release or package publication is required.

## Deploy through Cloudflare

1. Use your own GitHub and Cloudflare accounts. The [deployment flow](https://developers.cloudflare.com/workers/platform/deploy-buttons/) creates a repository, Worker and D1 database. Choose a new database. You manage access, retention and any Cloudflare charges.
2. Enter your Apple team ID in `APPLE_TEAM_ID` and your iOS app’s bundle identifier in `APPLE_BUNDLE_ID`. These values can appear in the repository. Use a private copy for private configuration.
3. Run `openssl rand -hex 32` twice locally. Store the first output as `SIGNING_KEY` and the second as `REPORT_TOKEN` in the secret prompts. Keep both out of Git and client code. Missing or invalid settings return HTTP 503.
4. Keep the detected `build` and `deploy` scripts. Both `bun run` and `npm run` work after installation. Verify that Cloudflare replaced the dummy database ID in your copy. Save the Worker URL.

## Try a local checkout instead

Clone the [public repository](https://github.com/NevoleMarek/cloudflare-analytics-worker) and run these commands from its root. `bundle` performs a Worker dry run without deploying.

Use Bun 1.5.0 and Node.js 24. Bun installs the frozen dependencies and runs the scripts. The demo uses the Node test runner and runs offline after installation. No Apple account, device or Cloudflare credentials are needed.

```bash
bun ci --ignore-scripts
bun run demo
bun run bundle
```

The demo creates a temporary D1 database and counts three events from two synthetic batches. A third enrollment deliberately reuses event IDs with a different app version. Its conflicting submission is rejected. Look for `opened: 2`, `saved_note: 1` and a ratio of `0.5`. Retrying the first event leaves its count unchanged. Only the test harness accepts synthetic proof. This exercise cannot confirm successful Apple verification on a device.

For a manual deployment, configure your own D1 database ID and Apple variables in [wrangler.json](../wrangler.json). Set the two secrets above on your Worker. With Cloudflare access configured, `bun run deploy` applies remote D1 migrations through the `DB` binding before publishing.

## Updates

Pin the SDK and Worker source to a reviewed upstream revision. Review upstream changes and migrations in your deployment copy before updating. Preserve your plans, bindings, secrets and generated files there. The upstream project does not need your configuration.

Changing the signing key invalidates outstanding grants. The reporting token can rotate independently.
