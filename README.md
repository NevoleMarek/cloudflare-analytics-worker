# Cloudflare Analytics Worker

Count opt-in, one-time iOS events in your own Worker and D1 database. [Connect an iOS app](#use-the-swift-client) to an existing deployment or [deploy your own Worker](#deploy-your-own-worker). Neither path requires a published package or global analytics CLI.

## Use the Swift client

In Xcode, add `https://github.com/NevoleMarek/cloudflare-analytics-worker.git` as a package dependency. Choose a reviewed commit such as `05d2c1d6dbf0adbca57f062d5e612995b3e6cc2b` and link **AnalyticsClient** to your iOS 17+ target. Use [the Swift setup](sdk/Swift/README.md) with your Worker origin and [generated events](#connect-your-app). Production collection requires App Attest and user consent.

The Swift client is optional. Native clients POST JSON to `/v1/apps/{app}/native/events/v2/{action}`, replacing `{action}` with `challenge`, `enroll` or `submit`. Enrollment verifies App Attest and issues signed grants. Submission requires a grant for a registered event. There is no arbitrary event write endpoint. Servers in any language can [read reports over HTTPS](#read-reports) with a server-only bearer token.

### Try Swift offline

Run the Swift 6 example from the repository root on macOS 14 or later with Xcode 16 or later.

```bash
swift run --package-path examples/swift-generated
```

The example prints `saved_note`. The [demo plan](examples/plan.json) maps a save with kind `note` to this key. The [note handler](examples/swift-generated/Sources/main.swift) records the generated `.saved(.note)` event in memory. It sends nothing to a Worker. Run `swift test` at the package root for the offline SDK tests.

## Deploy your own Worker

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/NevoleMarek/cloudflare-analytics-worker)

1. Use your own GitHub and Cloudflare accounts. The [deployment flow](https://developers.cloudflare.com/workers/platform/deploy-buttons/) creates a repository, Worker and D1 database. Choose a new database. You manage access, retention and any Cloudflare charges.
2. Enter your Apple team ID in `APPLE_TEAM_ID` and your iOS app’s bundle identifier in `APPLE_BUNDLE_ID`. These values can appear in the repository. Use a private copy for private configuration.
3. Run `openssl rand -hex 32` twice locally. Store the first output as `SIGNING_KEY` and the second as `REPORT_TOKEN` in the secret prompts. Keep both out of Git and client code. Missing or invalid settings return HTTP 503.
4. Keep the detected `build` and `deploy` scripts. Both `bun run` and `npm run` work after installation. The deploy command applies remote migrations through the `DB` binding before publishing. Verify that Cloudflare replaced the dummy database ID in your copy. Save the Worker URL.

### Try a local checkout instead

Clone the [public repository](https://github.com/NevoleMarek/cloudflare-analytics-worker) and run these commands from its root. `bundle` performs a Worker dry run without deploying.

Use Bun 1.5.0 and Node.js 24. Bun installs the frozen dependencies and runs the scripts. The demo uses the Node test runner and runs offline after installation. No Apple account, device or Cloudflare credentials are needed.

```bash
bun ci --ignore-scripts
bun run demo
bun run bundle
```

The demo creates a temporary D1 database and counts three events from two synthetic batches. A third enrollment deliberately reuses event IDs with a different app version. Its conflicting submission is rejected. Look for `opened: 2`, `saved_note: 1` and a ratio of `0.5`. Retrying the first event leaves its count unchanged. Only the test harness accepts synthetic proof. This exercise cannot confirm successful Apple verification on a device.

For a manual deployment, configure your own D1 database ID and Apple variables in [wrangler.json](wrangler.json). Set the two secrets above on your Worker. With Cloudflare access configured, `bun run deploy` applies remote D1 migrations before publishing.

## Read reports

The initial deployment uses the [demo plan](examples/plan.json). To check access, set `WORKER_URL` to your Worker origin and load `REPORT_TOKEN` from your secret manager. On a fresh database, `/report/events/v2` returns `{"rows":[]}`. The `/report/metrics` response also has empty rows and includes the ratio kind, numerator, denominator and eligible plan versions.

```bash
curl -fsS -H "Authorization: Bearer $REPORT_TOKEN" \
  "$WORKER_URL/v1/apps/demo/report/events/v2"
curl -fsS -H "Authorization: Bearer $REPORT_TOKEN" \
  "$WORKER_URL/v1/apps/demo/report/metrics?numerator=saved_note&denominator=opened"
```

Reports default to production. Add `environment=development` for development attestations. Replace `demo` with your plan’s app name when you switch plans.

## Connect your app

In your deployment copy, run `bun ci --ignore-scripts` with Bun 1.5.0 and Node.js 24 before generating your plan.

1. Copy the example plan into your deployment repository under `plans/`. Choose a stable app name and Swift client name. Give every allowed event and property combination its own key. Set `participationKey` to one of these keys. See [plan validation](src/plan.ts).
2. In [src/plans.ts](src/plans.ts), change the import path from `../examples/plan.json` to your file, for example `../plans/v1.json`. Keep the synthetic examples intact for tests.
3. Generate definitions into your app target, outside the SDK. Pass all supported versions. The newest version per app determines the generated code. Either output flag can be omitted.

```bash
bun run generate --swift ../MyApp/Events.swift --typescript ../MyApp/events.ts plans/*.json
bun run generate --check --swift ../MyApp/Events.swift --typescript ../MyApp/events.ts plans/*.json
bun run build
bun run test
```

4. Deploy the registered plans before shipping the client. Follow the [Swift setup](sdk/Swift/README.md) with your Worker origin and generated event type. TypeScript output provides event types and plan metadata only.

For changes, add a new JSON file with a higher `planVersion`. Register both versions, for example `registerPlans([v1, v2], [])`. Keep existing keys and meanings stable. Keep old plans registered for historical reports and outstanding grants. Repeat generation and checks in your own CI. Changing the signing key invalidates outstanding grants. The reporting token can rotate independently.

## Embed the server in another Worker

The optional `cloudflare-analytics-worker/server` and `cloudflare-analytics-worker/render` exports are TypeScript source. Use a TypeScript-aware bundler with TypeScript’s `bundler` module resolution and Node.js 24 types. Pin a Git checkout of this repository to a reviewed revision next to your project, for example in `../worker`. Run `bun ci --ignore-scripts` in that checkout. Add the local dependency below to your consuming project’s `package.json` and run `bun install` there. Keep the checkout available during builds.

```json
{
  "dependencies": {
    "cloudflare-analytics-worker": "link:../worker"
  }
}
```

Use Node.js 24 and enable `nodejs_compat` in your Worker. The [server entry point](src/server.ts) leaves plan registration and Worker configuration to you. The [generator](scripts/sdk/render.ts) returns strings without reading arguments or writing files.

```ts
import { appleVerifier, createDb, parsePlan, planRoutes, registerPlans } from "cloudflare-analytics-worker/server";
import { render } from "cloudflare-analytics-worker/render";
import source from "./plans/v1.json";

const plan = parsePlan(source);
const registry = registerPlans([source], []);
const { swift, typescript } = render([source]);
```

Run generation at build time. For request handling, follow [the Worker entry point](src/index.ts) with your own registry. Validate both secrets and Apple identifiers, pass your D1 binding to `createDb` and mount `planRoutes` on Hono with your registry and `appleVerifier`. Apply [the schema](migrations/0001_events.sql) and schedule receipt cleanup in your deployment.

## Data and updates

D1 stores aggregate counts grouped by app, environment, UTC participation week, platform, app version, plan version and slot. It also stores hashed event receipts and random attempt IDs for deduplication. Grants expire one year after the participation week ends. A daily job removes expired receipts. Counts remain until the operator removes them. Small cohorts can reveal activity. Ratios compare counts and cannot identify unique users or prove conversion. Keep personal data out of plans and review your infrastructure logs.

Pin the SDK and Worker source to a reviewed upstream revision. Review upstream changes and migrations in your deployment copy before updating. Preserve your plans, bindings, secrets and generated files there. The upstream project does not need your configuration.

[MIT license](LICENSE) · [Dependency notices](THIRD_PARTY_NOTICES.txt)
