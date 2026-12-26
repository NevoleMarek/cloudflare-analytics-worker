# Record one-time events on a website

Count opt-in events in the same Worker and D1 database as an iOS app, or without one.

## Install

```bash
bun add github:NevoleMarek/cloudflare-analytics-worker#<reviewed commit>
```

The [client](../sdk/TypeScript/client.ts) is one TypeScript file without dependencies. Your bundler must compile it. Next.js needs the package in [`transpilePackages`](https://nextjs.org/docs/app/api-reference/config/next-config-js/transpilePackages).

## Use

[Generate](events.md) `events.ts` from your plan. Create the client once per page load, because the constructor sends what earlier visits left behind.

```ts
import { AnalyticsClient } from "cloudflare-analytics-worker/client";
import { demoPlan } from "./events";

export const analytics = new AnalyticsClient(demoPlan, {
  url: "https://analytics.example.com", // Your Worker's origin
});

analytics.enable(); // On explicit opt-in
analytics.record("saved_note"); // After a note is saved
analytics.disable(); // On withdrawal
analytics.enabled; // The saved choice, for your settings page
```

- Methods save to `localStorage` before they return and send afterwards. If sending fails, the next event or page load tries again.
- `enable()` and `disable()` throw if the browser cannot save the choice. Tell the visitor. `record()` never throws.
- Rendering on a server is safe, but call `enable()` and `disable()` only in the browser.
- For local development, add `http://localhost:3000`, or your own port, to `WEB_ORIGINS` in the Worker's `.dev.vars`. Events from `http://` sites count as development: read them with [`platform=web&environment=development`](reference.md#read-reports).
- Failures appear in the browser's network tab and as debug messages in its console.

## Before going live

1. [Set `WEB_ORIGINS`](deploy.md#accept-web-events) and deploy the Worker with your plan. Until then, events wait in the browser.
2. Name the local storage and the counted events in your opt-in text. See [Privacy](privacy.md#websites).
3. If your site has a content security policy, allow your Worker in `connect-src`.
4. Opt in once on the live site and check that the request returns HTTP 204. A CORS error means that `WEB_ORIGINS` lacks the site's exact origin or the Worker is misconfigured, HTTP 404 that the plan is not registered.

## Limits

- **Counts can be faked.** Any script can send an allowed `Origin` header. The rate limit only slows it down, and made-up events can [use up the database that iOS shares](deploy.md#limit-abuse-and-cost). Web counts prove neither a unique visitor nor that the event happened. Compare them only with other web counts.
- **Repeat counts.** A visitor who opts out and in again, clears storage or uses another browser counts again. Safari deletes this storage after [seven days of use without a click or key press on your site](https://webkit.org/tracking-prevention/).
- **Missing counts.** Events added in a later plan are not recorded for visitors who already opted in. Visitors who block requests to your Worker are not counted.
- **Delays.** People behind one IP address share the rate limit. Reaching it delays their events until a later event or page load, but loses none.
- **Expiry.** Events can be sent until one year after the week of the opt-in. If the visitor's clock was more than a year behind, they are lost.
- **Browsers.** Chrome 103, Firefox 100 and Safari 16 or later, over HTTPS or on localhost. Older browsers deliver no events, and `enable()` throws on other `http://` sites.
