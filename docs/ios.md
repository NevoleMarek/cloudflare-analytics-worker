# Record one-time events on iOS

## Try the demo plan offline

From the repository root on macOS 14 or later with Xcode 16 or later, run the example.

```bash
swift run --package-path examples/swift-generated
swift test
```

The example prints `saved_note`. The [note handler](../examples/swift-generated/Sources/main.swift) passes `.saved(.note)` to an in-memory recorder. This checks the mapping from the [demo plan](../examples/plan.json) to [DemoEvent](../examples/swift-generated/Sources/Events.swift). It skips App Attest and sends no requests.

## Connect your event plan

In Xcode, add `https://github.com/NevoleMarek/cloudflare-analytics-worker.git` as a package dependency at a reviewed commit and link **WorkerAnalytics** to your iOS 17+ app. No tagged release is required. You can also add a pinned local checkout as a package. Use Swift 6 and enable App Attest for production. Give your app a three-part numeric marketing version such as `1.2.3`; otherwise creating the client throws `invalidVersion`.

Add your [generated Swift file](events.md) to the **app target**. It must import `WorkerAnalytics` and implement [AnalyticsEvent](../sdk/Swift/Sources/WorkerAnalytics/AnalyticsEvent.swift). Match the app ID, version, digest, ordered event keys and participation key to your service. If your app has its own type named like an SDK type, qualify the SDK's, for example `WorkerAnalytics.ClientError`.

Use the [README construction example](../README.md) with your generated type. Existing installations retain their original plan and endpoint, and ignore events added in later plans. Keep those routes available across upgrades. Changing the origin throws `changedEndpoint`. Redirects are blocked. See the [native HTTP protocol](reference.md#native-ingestion).

## Handle consent and app lifecycle

Collection starts off. Each new opt-in requires an explicit user action and a supported physical iOS device running a release build with a verified production App Store transaction. Debug builds, simulators and TestFlight cannot opt in, record or deliver events.

Serialize changes to the user's choice and handle persistence errors before showing success. Call methods from the corresponding async handlers.

| When | Method and behavior |
| --- | --- |
| Launch or foreground | `try await client.resume()` restores consent and verifies distribution. Never restore consent with `enable()`. |
| Explicit opt-in | `try await client.enable()` queues participation and schedules delivery without waiting for enrollment. Await it before recording. |
| Explicit opt-in with known events | `try await client.enable(alreadyReached: [.saved(.note)])` queues the snapshot atomically with participation. Only the call starting a new opt-in supplies it. |
| Event occurs | `try await client.record(.saved(.note))` queues and schedules delivery. Other events wait for participation's HTTP 204 acknowledgement. While off, and until `resume()` has run, it drops the event. |
| Await currently due work | `try await client.flush()` waits for currently due work. Backoff and consent still apply, with no acceptance guarantee. |
| Background | `await client.suspend()` pauses delivery. App Attest work in progress may finish, but nothing is sent. |
| Withdrawal | `try await client.disable()` works offline and on unsupported builds, cancels work and clears pending reports. It cannot recall requests already sent. If it throws, the choice may still be saved: call it again before resuming, including on the next launch. |

## Handle failures

- Failed opt-in verification saves no choice and queues nothing. Show the failure. After `ClientError.distributionUnverified` the user can try again. `ClientError.unsupported` means this device or build cannot collect.
- On resume, StoreKit errors trigger foreground retries and existing reports stay queued. While restored-user verification is pending or unavailable, recording throws `ClientError.distributionUnverified`, or `ClientError.unsupported` on an unsupported device or build. Discard that occurrence.
- An installation stops collecting for good about one year after its first opt-in. `consent` returns nil when permanently closed or expired. Treat nil as disabled, check again on resume, and keep withdrawal available. A new opt-in after closure or expiry throws `ClientError.collectionUnavailable`, or a verification error if that check fails first. Successful opt-in does not guarantee delivery.
- Terminating the app or locking the device during App Attest key generation or attestation can permanently close enrollment. The client never generates a replacement key.

## Check before release

Development builds send nothing, so they cannot reveal these mistakes.

- The event plan is deployed. Until it is, clients send no events, and they give up 14 days after opt-in.
- The Worker's Apple team ID and bundle ID match the app. A wrong ID closes installations for good.
- You have reviewed [privacy and retention](privacy.md).
- After release, your first production opt-in appears in the [report](reference.md#read-reports).
