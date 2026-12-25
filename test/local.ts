import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { D1Database } from "@cloudflare/workers-types";
import { Hono } from "hono";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import plan from "../examples/plan.json";
import { registerPlans } from "../src/plan-registry";
import { handleError, planRoutes } from "../src/plan-routes";

export async function migrate(mf: Miniflare) {
  const db = await mf.getD1Database("DB", "local");
  const schema = await readFile("migrations/0001_events.sql", "utf8");
  await db.exec(schema.replaceAll("\n", " ").replaceAll("; ", ";\n").trim());
  return db as unknown as D1Database;
}

export async function local(port: number) {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      port,
      host: "127.0.0.1",
      workers: [
        {
          name: "local",
          script: "export default {}",
          modules: true,
          d1Databases: ["DB"],
        },
      ],
    }),
  );
  try {
    const binding = await migrate(mf);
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
    const token = randomBytes(32).toString("hex");
    const secret = randomBytes(32).toString("hex");
    const clock = { now: Date.UTC(2099, 0, 1) };
    planRoutes(api, binding, {
      apps: [
        { registry, verifier },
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
    async function issue(data = input) {
      const { challenge } = (await (await post("challenge", data)).json()) as {
        challenge: string;
      };
      const enrolled = await post("enroll", {
        ...proof,
        eventIds: data.eventIds,
        challenge,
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
      issue,
      proof,
      input,
      registry,
      secret,
      binding,
      clock,
      async [Symbol.asyncDispose]() {
        await mf.dispose();
      },
    };
  } catch (error) {
    await mf.dispose();
    throw error;
  }
}
