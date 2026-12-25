# Privacy and retention

D1 stores aggregate counts grouped by app, environment, UTC participation week, platform, app version, plan version and slot. It also stores hashed event receipts and random attempt IDs for deduplication. Grants expire one year after the participation week ends. A daily job removes expired receipts. Counts remain until the operator removes them. Small cohorts can reveal activity. Ratios compare counts and cannot identify unique users or prove conversion. Keep personal data out of plans and review your infrastructure logs.

## Review privacy before shipping

The [privacy manifest](../sdk/Swift/Sources/WorkerAnalytics/PrivacyInfo.xcprivacy) declares product interaction for analytics, with no tracking or identity linkage. Check [Apple's privacy guidance](https://developer.apple.com/documentation/bundleresources/describing-data-use-in-privacy-manifests) against your events, infrastructure and retention practices. Update your disclosures for additional data categories or uses.

- Enrollment sends the original UTC participation week, app version, plan metadata and all random event IDs together with App Attest evidence across two requests. Each submission uses a single grant. Retaining enrollment payloads, grants or network logs can allow correlation. Review logging at every layer.
- Local files use complete file protection and are excluded from backups. Withdrawal preserves the exact original consent date, UTC week, app version, plan, endpoint and deduplication state. Withdrawal permanently retires every queued event, including reports never sent. Withdrawal before participation receives HTTP 204 closes collection for this installation. After acknowledgement, only grants for events never queued remain available on a later opt-in. Removing the app deletes its local files.
- Each local delivery deadline is 14 elapsed days from first queueing, capped at one calendar year after the end of the original UTC participation week. Participation and already-reached events start at verified opt-in. Time offline, verification on relaunch, enrollment, waiting for participation and retry delays all count. Duplicate calls and lost acknowledgements never extend the window.
- At the deadline the client stops starting requests for that event. Deadlines use the device clock. Clock changes can affect when the client detects expiry. Reading consent and suspending do not write to storage. For active installations, the client cleans up expired reports on the next resume, opt-in, record or flush, even if distribution verification fails. Event times and delivery deadlines stay off the wire.
- Withdrawal deletes the saved choice, then tries to clear the queue. If clearing fails, the reports stay on the device unsent until `disable()` or an `enable()` that passes distribution verification retires them.
- Requests use a fixed `User-Agent` and `Accept-Language` that reveal nothing about the user, app version or device.

## Websites

The [browser client](web.md) stores and sends nothing before opt-in and never loads third-party scripts. After opt-in it keeps in `localStorage` the UTC week, the plan version, one random ID per plan event, and which events were recorded and sent. Opting out erases all of it in every open tab. Requests already started cannot be recalled.

Each request carries one event, its random ID, the opt-in week and the plan version. Nothing in it links two events of one visitor, and it has no cookies or referrer. The browser adds your site's origin. Cloudflare's network sees the visitor's IP address and user agent on every request. If you log requests, address and time can link a visitor's events. The Worker stores neither address nor user agent. It uses the IP address only as the key for Cloudflare's rate limiter, which counts requests over 60 seconds.
