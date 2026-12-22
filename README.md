# Cloudflare Analytics Worker

Record opt-in, one-time iOS events with the [Swift client](sdk/Swift/README.md) and App Attest. Read aggregate counts from your own Cloudflare Worker and D1 database.

## Record a Swift event offline

Run the Swift 6 example from the repository root on macOS 14 or later with Xcode 16 or later.

```bash
swift run --package-path examples/swift-generated
```

The example prints `saved_note`. The [demo plan](examples/plan.json) maps a save with kind `note` to this key. The [note handler](examples/swift-generated/Sources/main.swift) records the generated `.saved(.note)` event in memory. It sends nothing to a Worker. Run `swift test` at the package root for the offline SDK tests.

## Try a local report

Use Node.js 24 and npm. After installing dependencies, the demo runs offline without an Apple account, device or Cloudflare credentials.

```bash
npm ci --ignore-scripts
npm run demo
```

The demo creates a temporary D1 database and counts three events from two synthetic batches. A third enrollment deliberately reuses event IDs with a different app version. Its conflicting submission is rejected. Look for `opened: 2`, `saved_note: 1` and a ratio of `0.5`. Retrying the first event leaves its count unchanged. Only the test harness accepts synthetic proof. This exercise cannot confirm successful Apple verification on a device.

## Deploy your own Worker

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/NevoleMarek/cloudflare-analytics-worker)

1. Use your own GitHub and Cloudflare accounts. The [deployment flow](https://developers.cloudflare.com/workers/platform/deploy-buttons/) creates a repository, Worker and D1 database. Choose a new database. You manage access, retention and any Cloudflare charges.
2. Enter your Apple team ID in `APPLE_TEAM_ID` and your iOS app’s bundle identifier in `APPLE_BUNDLE_ID`. These values can appear in the repository. Use a private copy for private configuration.
3. Run `openssl rand -hex 32` twice locally. Store the first output as `SIGNING_KEY` and the second as `REPORT_TOKEN` in the secret prompts. Keep both out of Git and client code. Missing or invalid settings return HTTP 503.
4. Keep `npm run build` and `npm run deploy`. The deploy command applies remote migrations through the `DB` binding before publishing. Verify that Cloudflare replaced the dummy database ID in your copy. Save the Worker URL.

The initial deployment uses the [demo plan](examples/plan.json). To check access, set `WORKER_URL` to your Worker origin and load `REPORT_TOKEN` from your secret manager. A fresh database returns `{"rows":[]}`.

```bash
curl -fsS -H "Authorization: Bearer $REPORT_TOKEN" \
  "$WORKER_URL/v1/apps/demo/report/events/v2"
curl -fsS -H "Authorization: Bearer $REPORT_TOKEN" \
  "$WORKER_URL/v1/apps/demo/report/metrics?numerator=saved_note&denominator=opened"
```

Reports default to production. Add `environment=development` for development attestations. Replace `demo` with your plan’s app name when you switch plans.

## Connect your app

1. Copy the example plan into your deployment repository under `plans/`. Choose a stable app name and Swift client name. Give every allowed event and property combination its own key. Set `participationKey` to one of these keys. See [plan validation](src/plan.ts).
2. In [src/plans.ts](src/plans.ts), replace the example import with your JSON import. Keep the synthetic examples intact for tests.
3. Generate definitions into your app target, outside the SDK. Pass all supported versions. The newest version per app determines the generated code. Either output flag can be omitted.

```bash
npm run generate -- --swift ../MyApp/Events.swift --typescript ../MyApp/events.ts plans/*.json
npm run generate -- --check --swift ../MyApp/Events.swift --typescript ../MyApp/events.ts plans/*.json
npm run build
npm test
```

4. Deploy the registered plans before shipping the client. Follow the [Swift setup](sdk/Swift/README.md) with your Worker origin and generated event type. TypeScript output provides event types and plan metadata only.

For changes, add a new JSON file with a higher `planVersion`. Register both versions, for example `registerPlans([v1, v2], [])`. Keep existing keys and meanings stable. Keep old plans registered for historical reports and outstanding grants. Repeat generation and checks in your own CI. Changing the signing key invalidates outstanding grants. The reporting token can rotate independently.

## Embed the server in another Worker

Pin a source checkout to a reviewed commit. Run `npm pack --ignore-scripts` at its root and install the resulting tarball in the consuming project. This private package exposes TypeScript source for a TypeScript-aware bundler or runner. Use Node.js 24 types and TypeScript’s `bundler` module resolution. The [server entry point](src/server.ts) leaves plan registration and Worker configuration to you. The [generator](scripts/sdk/render.ts) returns strings without reading arguments or writing files.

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
