# Record one-time events on iOS

## Try the demo plan offline

From the repository root on macOS 14 or later with Xcode 16 or later, run the example.

```bash
swift run --package-path examples/swift-generated
```

The example prints `saved_note`. The [note handler](../../examples/swift-generated/Sources/main.swift) passes `.saved(.note)` to an in-memory recorder. This checks the mapping from the [demo plan](../../examples/plan.json) to [DemoEvent](../../examples/swift-generated/Sources/Events.swift). It skips App Attest and sends no requests.

## Connect your event plan

Add the repository root as a Swift package in Xcode and link **AnalyticsClient** to your iOS 17+ app. Use Swift 6 and enable App Attest for production. Give your app a three-part numeric marketing version such as `1.2.3`.

Add your [generated Swift file](../../README.md#connect-your-app) to the **app target**. It must import `AnalyticsClient` and implement [AnalyticsEvent](Sources/AnalyticsClient/AnalyticsEvent.swift). Match the app ID, version, digest, ordered event keys and participation key to your service.

Create one long-lived client per app ID. Replace the example origin with your HTTPS origin and `DemoEvent` with your generated type.

```swift
import AnalyticsClient
import Foundation

func makeClient() throws -> AnalyticsClient<DemoEvent> {
    guard let origin = URL(string: "https://analytics.example.org") else {
        throw ClientError.invalidBaseURL
    }
    return try AnalyticsClient<DemoEvent>(baseURL: origin)
}
```

After opt-in, the same handler can pass the event to the client with `try await noteDidSave { try await client.record($0) }`.

The client appends `/v1/apps/{appID}/native/events/v2/` and calls `challenge`, `enroll` and `submit`. Redirects are blocked. Existing installations keep their original plan and endpoint. Keep those routes available across upgrades. Changing the origin for an existing installation throws `changedEndpoint`.

## Handle consent and app lifecycle

Call these methods from your app's corresponding async handlers. Serialize changes to the user's choice and handle persistence errors before showing success.

| When | Call |
| --- | --- |
| App enters the foreground | `try await client.resume()` |
| User explicitly opts in | `try await client.enable()` |
| User explicitly opts in with an existing saved note | `try await client.enable(alreadyReached: [.saved(.note)])` |
| A note is saved | `try await client.record(.saved(.note))` |
| App enters the background | `await client.suspend()` |
| User opts out | `try await client.disable()` |

Collection starts off. Use `resume()` on launch. Never call `enable()` from a saved app toggle. Each new opt-in requires an explicit user action and a supported physical iOS device running a release build with a verified production App Store transaction. Debug builds, simulators and TestFlight cannot opt in, record or deliver events.

- **First opt-in and reactivation** — Await `enable()` before recording. If verification fails, it throws `ClientError.distributionUnverified` without saving a new choice or queuing participation. Show the failure. A thrown StoreKit error allows a fresh user-initiated retry. The client remembers an unsupported device or a failed production check until withdrawal or client recreation. Successful opt-in schedules delivery without waiting for enrollment. Use `enable(alreadyReached:)` to queue known milestones in the same local write as automatic participation. Only the first call starting a new opt-in supplies this snapshot. Once enabled, use `record(_:)` as each milestone occurs. Other events wait for participation's HTTP 204 acknowledgement.
- **Unavailable installations** — `consent` returns nil when collection is permanently closed or expired. Treat `nil` as disabled. A new opt-in after closure or expiry throws `ClientError.collectionUnavailable` on a verified build. A successful opt-in does not guarantee delivery. Check `consent` again on resume and keep withdrawal available even when it returns nil.
- **Returning users** — `resume()` restores consent and verifies distribution again on each launch. A thrown StoreKit error triggers foreground retries. Existing reports stay queued. While verification is pending or unavailable for a restored user, `record()` throws `ClientError.distributionUnverified`. Discard that occurrence. While off, recording does nothing.
- **Suspension** — Delivery pauses. Suspending or terminating during App Attest key generation or attestation can permanently close enrollment for the installation. The client never generates a replacement key.
- **Withdrawal** — `disable()` works offline and on unsupported builds. It cancels work and clears pending reports. It cannot recall requests already sent. If cleanup fails, retry before resuming, including on the next launch.

## Review privacy before shipping

The [privacy manifest](Sources/AnalyticsClient/PrivacyInfo.xcprivacy) declares product interaction for analytics, with no tracking or identity linkage. Check [Apple's privacy guidance](https://developer.apple.com/documentation/bundleresources/describing-data-use-in-privacy-manifests) against your events, infrastructure and retention practices. Update your disclosures for additional data categories or uses.

- Enrollment sends the original UTC participation week, app version, plan metadata and all random event IDs together with App Attest evidence across two requests. Each submission uses a single grant. Retaining enrollment payloads, grants or network logs can allow correlation. Review logging at every layer.
- Local files use complete file protection and are excluded from backups. Withdrawal preserves the exact original consent date, UTC week, app version, plan, endpoint and deduplication state. Withdrawal permanently retires every queued event, including reports never sent. Withdrawal before participation receives HTTP 204 closes collection for this installation. After acknowledgement, only grants for events never queued remain available on a later opt-in. Removing the app deletes its local files.
- Each local delivery deadline is 14 elapsed days from first queueing, capped at one calendar year after the end of the original UTC participation week. Participation and already-reached milestones start at verified opt-in. Time offline, verification on relaunch, enrollment, waiting for participation and retry delays all count. Duplicate calls and lost acknowledgements never extend the window.
- At the deadline the client stops starting requests for that event. Deadlines use the device clock. Clock changes can affect when the client detects expiry. Reading consent and suspending do not write to storage. For active installations, the client cleans up expired reports on the next resume, opt-in, record or flush, even if distribution verification fails. The client drops reports without a known queue deadline. It permanently closes older installations that lack a retention version because it cannot tell which grants were previously queued. Event times and delivery deadlines stay off the wire.
- If the saved choice is off or missing, `resume()`, `record(_:)` and `flush()` leave any orphaned queue untouched. An explicit `enable()` or `disable()` attempts to clear those reports. If withdrawal is pending, `resume()` retries cleanup.
