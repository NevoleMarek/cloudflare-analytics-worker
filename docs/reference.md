# HTTP and embedding

## Native ingestion

The Swift client is optional. Native clients POST JSON to `/v1/apps/{app}/native/events/v2/{action}`, replacing `{action}` with `challenge`, `enroll` or `submit`. Enrollment verifies App Attest and issues signed grants. Submission requires a grant for a registered event. There is no arbitrary event POST. See the [request schemas](../src/plan-schema.ts) and [offline protocol tests](../test/api.test.ts) for exact payloads.

## Web ingestion

Browsers on the [listed origins](deploy.md#accept-web-events) can POST JSON to `/v1/apps/{app}/web/events/v2`, one event per request:

```json
{
  "participationWeek": "2026-W51",
  "planVersion": 1,
  "planDigest": "3c8865628e5c131c2a06527a99114b05b872671f57707a81a79fa80e11f672bb",
  "key": "saved_note",
  "eventId": "0b9f4c1e-5d0a-4c57-9a53-3f1f5c9e2d11"
}
```

`participationWeek` is the UTC ISO week of the opt-in. `eventId` is a random UUIDv4: repeat it when you retry, and never share it between events. The Worker sets the app version to `0.0.0`.

| HTTP status | Meaning                                                                       |
| ----------- | ----------------------------------------------------------------------------- |
| 204         | Counted, now or by an earlier request.                                        |
| 422         | Can never count: malformed, expired, not in the plan, or a conflicting ID.    |
| 403         | The origin is not listed.                                                     |
| 404         | The web route is off, the plan is not registered or the week has not started. |
| 429         | Too many requests from this IP address, or this /64 network for IPv6.         |

Drop an event only after 204 or 422. Retry it later after anything else.

## Read reports

The initial deployment uses the [demo plan](../examples/plan.json). To check access, set `WORKER_URL` to your Worker origin and load `REPORT_TOKEN` from your secret manager. On a fresh database, `/report/events/v2` returns `{"rows":[]}`. The `/report/metrics` response also has empty rows and includes the ratio kind, numerator, denominator and eligible plan versions.

```bash
curl -fsS -H "Authorization: Bearer $REPORT_TOKEN" \
  "$WORKER_URL/v1/apps/demo/report/events/v2"
curl -fsS -H "Authorization: Bearer $REPORT_TOKEN" \
  "$WORKER_URL/v1/apps/demo/report/metrics?numerator=saved_note&denominator=opened"
```

Reports default to production and iOS. Add `environment=development` for development attestations and `http://` websites. Add `platform=web` for web counts, which no report mixes with iOS. Replace `demo` with your plan’s app name when you switch plans.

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

Run generation at build time. For request handling, follow [the Worker entry point](../src/index.ts) with your own registry. Validate both secrets and Apple identifiers. Mount `planRoutes` on Hono with your D1 binding and registry. Give each app `verifier: appleVerifier(…)` for iOS routes, `web: { origins, limiter }` with exact origins and a [rate limit binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) for the web route, or both. `planRoutes` throws if the signing key is not 64 lowercase hexadecimal characters. `planRoutes` owns `/v1/apps/{app}/`; other routes mounted there afterwards get `Cache-Control: no-store`, and those under `report/` need the report token. Apply [the schema](../migrations/0001_events.sql) and schedule receipt cleanup in your deployment.
