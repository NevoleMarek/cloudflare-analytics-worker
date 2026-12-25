# Cloudflare Analytics Worker

Count opt-in, one-time iOS and website events in your own Cloudflare Worker and D1 database. Live iOS events require an App Store build with App Attest. [Try the offline demo](docs/ios.md#try-the-demo-plan-offline).

[Set up the Swift package in Xcode](docs/ios.md#connect-your-event-plan) and add [DemoEvent](examples/swift-generated/Sources/Events.swift). Set `workerURL` to your Worker's HTTPS origin as a `Foundation.URL`. Reuse the client.

```swift
import WorkerAnalytics
let client = try AnalyticsClient<DemoEvent>(baseURL: workerURL)
try await client.resume() // On launch and foreground
try await client.enable() // On explicit opt-in
try await client.record(.saved(.note)) // After a note is saved
```

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/NevoleMarek/cloudflare-analytics-worker)

For websites, use the [browser client](docs/web.md).

From a [configured checkout](docs/deploy.md), install dependencies and deploy.

```bash
bun ci --ignore-scripts
bun run deploy
```

[Event plans](docs/events.md) · [HTTP and reports](docs/reference.md) · [Privacy](docs/privacy.md) · [MIT](LICENSE) · [Dependency notices](THIRD_PARTY_NOTICES.txt)
