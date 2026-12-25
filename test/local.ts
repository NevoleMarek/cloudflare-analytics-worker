import { randomBytes } from "node:crypto";
import type { TestContext } from "node:test";
import type { D1Database } from "@cloudflare/workers-types";
import {
  handleError,
  planRoutes,
  registerPlans,
} from "cloudflare-analytics-worker/server";
import { Hono } from "hono";
import { createTestHarness } from "wrangler";
import plan from "../examples/plan.json";

export const site = "https://site.example";
export const hex = () => randomBytes(32).toString("hex");

// Runs src/index.ts in workerd with its own migrated D1 database.
export async function startWorker(
  t: TestContext,
  secrets?: Record<string, string>,
) {
  const server = createTestHarness({
    workers: [{ configPath: "wrangler.json", secrets }],
  });
  t.after(() => server.close());
  await server.listen();
  const worker = server.getWorker<{ DB: D1Database }>();
  await worker.applyD1Migrations("DB");
  return { worker, db: (await worker.getEnv()).DB };
}

// Serves the routes in this process, with a test clock and a fake verifier.
// Without a database, a request that reaches it gets HTTP 500.
export function local(db = {} as D1Database) {
  const api = new Hono();
  api.onError(handleError);
  const registry = registerPlans([
    plan,
    { ...plan, planVersion: 2, slots: [plan.slots[0]] },
  ]);
  // Only this test harness accepts a synthetic attestation.
  const verifier = {
    enroll: ({ attestation }: { attestation: string }) =>
      attestation === "AQID" ? "test" : null,
  };
  const limiter = { limit: async (_: { key: string }) => ({ success: true }) };
  const web = { origins: [site, "http://localhost:3000"], limiter };
  const token = hex();
  const secret = hex();
  const clock = { now: Date.UTC(2099, 0, 1) };
  planRoutes(api, db, {
    apps: [
      { registry, verifier, web },
      { registry: registerPlans([{ ...plan, app: "other" }]), verifier },
    ],
    clock: () => clock.now,
    token,
    secret,
  });
  const ids = plan.slots.map(() => crypto.randomUUID());
  const input = {
    environment: "production",
    participationWeek: "2099-W01",
    platform: "ios",
    appVersion: "1.0.0",
    planVersion: 1,
    planDigest: registry.plans[0].planDigest,
    eventIds: ids,
  };
  const proof = {
    keyId: randomBytes(32).toString("base64"),
    attestation: "AQID",
    eventIds: ids,
  };
  function post(action: string, data: unknown, app = "demo") {
    return api.request(`/v1/apps/${app}/native/events/v2/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  }
  function report(route = "events/v2", app = "demo", auth = token) {
    return api.request(`/v1/apps/${app}/report/${route}`, {
      headers: { Authorization: "Bearer " + auth },
    });
  }
  async function challenge(data = input) {
    const response = await post("challenge", data);
    return ((await response.json()) as { challenge: string }).challenge;
  }
  async function issue(data = input) {
    const enrolled = await post("enroll", {
      ...proof,
      eventIds: data.eventIds,
      challenge: await challenge(data),
    });
    if (enrolled.status !== 200)
      throw Error("Enrollment failed: " + enrolled.status);
    return (await enrolled.json()) as {
      grants: { key: string; grant: string }[];
      expiresAt: number;
    };
  }
  return {
    api,
    post,
    report,
    challenge,
    issue,
    proof,
    input,
    registry,
    secret,
    clock,
    limiter,
  };
}
