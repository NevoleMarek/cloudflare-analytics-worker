# Deploy a Worker

Use the [Deploy to Cloudflare button](../README.md) or configure a checkout manually.

## Deploy through Cloudflare

1. Use your own GitHub and Cloudflare accounts. The [deployment flow](https://developers.cloudflare.com/workers/platform/deploy-buttons/) creates a repository, Worker and D1 database. Choose a new database. You manage access, retention and any Cloudflare charges.
2. Enter your Apple team ID in `APPLE_TEAM_ID` and your iOS app’s bundle identifier in `APPLE_BUNDLE_ID`. These values can appear in the repository. Use a private copy for private configuration.
3. Run `openssl rand -hex 32` twice locally. Store the first output as `SIGNING_KEY` and the second as `REPORT_TOKEN` in the secret prompts. Keep both out of Git and client code. Missing or invalid settings return HTTP 503.
4. Keep the detected `build` and `deploy` scripts. Both `bun run` and `npm run` work after installation. Verify that Cloudflare replaced the dummy database ID in your copy. Save the Worker URL.

## Accept web events

The web route returns HTTP 404 until you list your websites.

1. Set `WEB_ORIGINS` in [wrangler.json](../wrangler.json) to their exact origins, separated by commas, for example `https://example.com,https://www.example.com`. Leave out paths, trailing slashes and wildcards. An invalid entry or a missing `WEB_LIMITER` binding returns HTTP 503 on every route.
2. Deploy the Worker with your [plan](events.md), then follow the [website setup](web.md).
3. Without an iOS app, leave both `APPLE_TEAM_ID` and `APPLE_BUNDLE_ID` blank. The Worker accepts blank values only with `WEB_ORIGINS`, and its iOS routes return HTTP 404. Never blank them while an iOS app uses this Worker: installed apps retry, but drop events after 14 days and can close an unfinished opt-in for good after one.

### Limit abuse and cost

The `WEB_LIMITER` binding allows about 100 requests per minute from one IP address, or one /64 network for IPv6. Cloudflare counts [approximately and separately in each location](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/), and Workers in your account with the same `namespace_id` share the count. Refused requests still count as Worker requests.

Web and iOS events share one database. On the Free plan, one address sending made-up events for a few hours can use up D1's [100,000 written rows per day](https://developers.cloudflare.com/d1/platform/pricing/), because each new event writes about four. All counting and reports, including iOS, then stop until 00:00 UTC.

For a limit outside the Worker, move it to a [custom domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) and add a [WAF rate limiting rule](https://developers.cloudflare.com/waf/rate-limiting-rules/). The Free plan includes one rule, which counts requests per IP address over 10 seconds. The rule does not cover the `workers.dev` address. In [wrangler.json](../wrangler.json), set [`workers_dev`](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) to `true` while any app or site uses that address, because adding a route there otherwise turns it off. Once nothing uses that address, set it to `false`.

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
