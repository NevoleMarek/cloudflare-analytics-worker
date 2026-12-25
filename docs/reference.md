# HTTP and embedding

## Native ingestion

The Swift client is optional. Native clients POST JSON to `/v1/apps/{app}/native/events/v2/{action}`, replacing `{action}` with `challenge`, `enroll` or `submit`. Enrollment verifies App Attest and issues signed grants. Submission requires a grant for a registered event. There is no arbitrary event POST. See the [request schemas](../src/plan-schema.ts) and [offline protocol tests](../test/api.test.ts) for exact payloads.

## Web ingestion

With a [Turnstile secret](deploy.md#accept-web-events), browsers on any origin can POST JSON to `/v1/apps/{app}/web/events/v2/{action}`. Without one these routes return HTTP 404.

- `enroll` takes `planVersion`, `planDigest`, `eventIds` and a Turnstile `token`, and answers like native enrollment. HTTP 401 means Turnstile refused the token or its `cData` is not the first event ID, HTTP 500 that the token could not be checked.
- `submit` takes a `grant` and answers like native submission.

Send one random UUIDv4 per plan slot in `eventIds`, in plan order. Set the widget's `cData` to the first one in lowercase. The Worker sets the participation week by its own clock and the app version to `0.0.0`.

## Read reports

The initial deployment uses the [demo plan](../examples/plan.json). To check access, set `WORKER_URL` to your Worker origin and load `REPORT_TOKEN` from your secret manager. On a fresh database, `/report/events/v2` returns `{"rows":[]}`. The `/report/metrics` response also has empty rows and includes the ratio kind, numerator, denominator and eligible plan versions.

```bash
curl -fsS -H "Authorization: Bearer $REPORT_TOKEN" \
  "$WORKER_URL/v1/apps/demo/report/events/v2"
curl -fsS -H "Authorization: Bearer $REPORT_TOKEN" \
  "$WORKER_URL/v1/apps/demo/report/metrics?numerator=saved_note&denominator=opened"
```

Reports default to production and iOS. Add `environment=development` for development attestations and Turnstile test keys. Add `platform=web` for web counts, which no report mixes with iOS. Replace `demo` with your plan’s app name when you switch plans.

## Embed in another Worker

The optional `cloudflare-analytics-worker/server` and `cloudflare-analytics-worker/render` exports are TypeScript source. Use a TypeScript-aware bundler with TypeScript’s `bundler` module resolution and Node.js 24 types. Pin a Git checkout of this repository to a reviewed revision next to your project, for example in `../worker`. Run `bun ci --ignore-scripts` in that checkout. Add the local dependency below to your consuming project’s `package.json` and run `bun install` there. Keep the checkout available during builds.

```json
{
  "dependencies": {
    "cloudflare-analytics-worker": "link:../worker"
  }
}
```

Use Node.js 24 and enable `nodejs_compat` in your Worker. The [server entry point](../src/server.ts) leaves plan registration and Worker configuration to you. The [generator](../scripts/sdk/render.ts) returns strings without reading arguments or writing files.

```ts
import { registerPlans } from "cloudflare-analytics-worker/server";
import { render } from "cloudflare-analytics-worker/render";
import source from "./plans/v1.json";

const registry = registerPlans([source]);
const { swift, typescript } = render([source]);
```

Run generation at build time. For request handling, follow [the Worker entry point](../src/index.ts) with your own registry. Validate both secrets and Apple identifiers. Mount `planRoutes` on Hono with your D1 binding and registry. Give each app `verifier: appleVerifier(…)` for iOS routes, `webVerifier: turnstileVerifier(secret)` for web routes, or both. `planRoutes` throws if the signing key is not 64 lowercase hexadecimal characters. `planRoutes` owns `/v1/apps/{app}/`; other routes mounted there afterwards get `Cache-Control: no-store`, and those under `report/` need the report token. Apply [the schema](../migrations/0001_events.sql) and schedule receipt cleanup in your deployment.
