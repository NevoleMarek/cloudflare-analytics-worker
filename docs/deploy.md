# Deploy a Worker

Use the [Deploy to Cloudflare button](../README.md) or configure a checkout manually.

## Deploy through Cloudflare

1. Use your own GitHub and Cloudflare accounts. The [deployment flow](https://developers.cloudflare.com/workers/platform/deploy-buttons/) creates a repository, Worker and D1 database. Choose a new database. You manage access, retention and any Cloudflare charges.
2. Enter your Apple team ID in `APPLE_TEAM_ID` and your iOS app’s bundle identifier in `APPLE_BUNDLE_ID`. These values can appear in the repository. Use a private copy for private configuration.
3. Run `openssl rand -hex 32` twice locally. Store the first output as `SIGNING_KEY` and the second as `REPORT_TOKEN` in the secret prompts. Keep both out of Git and client code. Missing or invalid settings return HTTP 503.
4. Keep the detected `build` and `deploy` scripts. Both `bun run` and `npm run` work after installation. Verify that Cloudflare replaced the dummy database ID in your copy. Save the Worker URL.

## Accept web events

Web enrollment is off until you set a [Turnstile](https://developers.cloudflare.com/turnstile/) secret. Until then the web routes return HTTP 404.

1. [Create a widget](https://developers.cloudflare.com/turnstile/get-started/widget-management/dashboard/) in **Invisible** mode, used only for analytics. List your site's hostnames: they decide which sites can enroll. Keep the sitekey for your site.
2. Store the widget's secret key with `bunx wrangler secret put TURNSTILE_SECRET_KEY`. A wrong secret returns HTTP 500 on every web enrollment.
3. Without an iOS app, leave both `APPLE_TEAM_ID` and `APPLE_BUNDLE_ID` blank. The Worker accepts blank values only with a Turnstile secret, and its iOS routes return HTTP 404. Never blank them while an iOS app uses this Worker: installed apps retry, but drop events after 14 days and can close an unfinished opt-in for good after one.

For local development, use [test keys](web.md#use). Never set a test secret on a deployed Worker: it accepts anyone.

## Try a local checkout instead

Clone the [public repository](https://github.com/NevoleMarek/cloudflare-analytics-worker) and run these commands from its root.

Use Bun 1.5.0 and Node.js 24. Bun installs the frozen dependencies and runs the scripts. The demo uses the Node test runner and runs offline after installation. No Apple account, device or Cloudflare credentials are needed.

```bash
bun ci --ignore-scripts
bun run demo
```

The demo creates a temporary D1 database and counts three events from two synthetic batches. A third enrollment deliberately reuses event IDs with a different app version. Its conflicting submission is rejected. Look for `opened: 2`, `saved_note: 1` and a ratio of `0.5`. Retrying the first event leaves its count unchanged. Only the test harness accepts synthetic proof. This exercise cannot confirm successful Apple verification on a device.

For a manual deployment, configure your own D1 database ID and Apple variables in [wrangler.json](../wrangler.json). Set the two secrets above on your Worker. With Cloudflare access configured, `bun run deploy` applies remote D1 migrations through the `DB` binding before publishing.

## Updates

Pin the SDK and Worker source to a reviewed upstream revision. Review upstream changes and migrations in your deployment copy before updating. Preserve your plans, bindings, secrets and generated files there.

Changing the signing key invalidates outstanding grants. The reporting token can rotate independently.
