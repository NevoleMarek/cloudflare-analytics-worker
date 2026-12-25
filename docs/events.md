# Register events

Start with an [installed deployment checkout](deploy.md#try-a-local-checkout-instead).

1. Copy the [example plan](../examples/plan.json) into your deployment repository under `plans/`. Choose a stable app name and Swift client name. Give every allowed event and property combination its own key. Set `participationKey` to one of these keys. See [plan validation](../src/plan.ts).
2. In [src/plans.ts](../src/plans.ts), change the import path from `../examples/plan.json` to your file, for example `../plans/v1.json`. Keep the synthetic examples intact for tests.
3. Generate definitions into your app target, outside the SDK. Pass all supported versions of one app. The newest version determines the generated code. Either output flag can be omitted. Existing files are replaced only if they were generated.

```bash
bun run generate --swift ../MyApp/Events.swift --typescript ../MyApp/events.ts plans/*.json
bun run generate --check --swift ../MyApp/Events.swift --typescript ../MyApp/events.ts plans/*.json
bun run build
bun run test
```

4. Deploy the registered plans before shipping the client. Follow the [iOS setup](ios.md) with your Worker origin and generated event type, or the [website setup](web.md) with your generated plan.

For changes, add a new JSON file with a higher `planVersion`. Register both versions, for example `registerPlans([v1, v2])`. Only installations that first opt in with the new version report its new events. Keep existing keys and meanings stable. Keep old plans registered for historical reports, outstanding grants and web opt-ins. Repeat generation and checks in your own CI.
