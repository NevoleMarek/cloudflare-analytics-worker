# Record one-time events on a website

Count opt-in events in the same Worker and D1 database as an iOS app, or without one.

[Install](#install) · [Use](#use) · [Before going live](#before-going-live) · [Develop locally](#develop-locally) · [Limits](#limits)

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
  sitekey: "0x4AAA...", // Your Turnstile widget's sitekey
});

analytics.enable(); // On explicit opt-in
analytics.record("saved_note"); // After a note is saved
analytics.disable(); // On withdrawal
analytics.enabled; // The saved choice, for your settings page
```

- Methods save to `localStorage` before they return and send afterwards. If sending fails, the next event or page load tries again.
- `enable()` and `disable()` throw if the browser cannot save the choice. Tell the visitor. `record()` never throws.
- Rendering on a server is safe, but call `enable()` and `disable()` only in the browser.
- Failures appear in the browser's network tab and as debug messages in its console.

## Before going live

1. [Create an invisible Turnstile widget and set its secret](deploy.md#accept-web-events). Deploy the Worker and plan before the site.
2. Link [Cloudflare's Turnstile privacy addendum](https://www.cloudflare.com/turnstile-privacy-policy/) from your privacy policy. Name the local storage, the counted events and the Turnstile check in your opt-in text. See [Privacy](privacy.md).
3. If your site has a content security policy, allow `https://challenges.cloudflare.com` in `script-src` and `frame-src`, and your Worker in `connect-src`.
4. Opt in once on the live site and check that enrollment returns HTTP 200. HTTP 500 means a wrong secret, or a token without the `cdata` that ties it to its events.

Do not go back to a Worker without web support. It refuses the events and clients then drop them.

## Develop locally

Use the sitekey `1x00000000000000000000BB` and set `TURNSTILE_SECRET_KEY` to `1x0000000000000000000000000000000AA`. These [test keys](https://developers.cloudflare.com/turnstile/troubleshooting/testing/) accept everyone. Read their counts with [`platform=web&environment=development`](reference.md).

## Limits

- **Weaker than iOS counts.** Turnstile filters out simple bots. It proves neither a unique visitor nor that the event happened. Compare web counts only with web counts.
- **Repeat counts.** A visitor who opts out and in again, clears storage or uses another browser counts again. Safari deletes this storage after [seven days of use without a click or key press on your site](https://webkit.org/tracking-prevention/).
- **Missing counts.** Visitors who fail the invisible challenge or block Cloudflare's script are not counted. Enrollment stops 14 days after opt-in. Events added in a later plan are not recorded for visitors who already enrolled.
- **Expiry.** Events can be sent until one year after the enrollment week.
- **Browsers.** Chrome 103, Firefox 100 and Safari 16 or later, over HTTPS or on localhost. Older browsers send nothing.
