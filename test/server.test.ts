import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import type { D1Database } from "@cloudflare/workers-types";
import { Hono } from "hono";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { render } from "cloudflare-analytics-worker/render";
import {
  parsePlan,
  planRoutes,
  registerPlans,
} from "cloudflare-analytics-worker/server";

test("A separate Worker can challenge the plan generated for its own client", async () => {
  const source = {
    app: "library",
    clientName: "Library",
    planVersion: 3,
    participationKey: "visited",
    slots: [{ key: "visited", event: "visited", properties: {} }],
  };
  const plan = parsePlan(source);
  const generated = render([source]);
  assert.ok(generated.swift.includes(plan.planDigest));
  assert.ok(generated.typescript.includes(plan.planDigest));

  const mf = new Miniflare(
    convertV4MiniflareOptions({
      name: "library",
      host: "127.0.0.1",
      port: 8924,
      script: "export default {}",
      modules: true,
      d1Databases: ["DB"],
    }),
  );
  try {
    const binding = await mf.getD1Database("DB", "library");
    const api = new Hono();
    planRoutes(api, binding as unknown as D1Database, {
      apps: [
        {
          registry: registerPlans([source]),
          verifier: { enroll: () => null },
        },
      ],
      clock: () => Date.UTC(2099, 0, 1),
      token: randomBytes(32).toString("hex"),
      secret: randomBytes(32).toString("hex"),
    });
    const request = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        environment: "production",
        platform: "ios",
        appVersion: "1.0.0",
        participationWeek: "2099-W01",
        planVersion: 3,
        planDigest: plan.planDigest,
        eventIds: [crypto.randomUUID()],
      }),
    };
    const accepted = await api.request(
      "/v1/apps/library/native/events/v2/challenge",
      request,
    );
    assert.equal(accepted.status, 200);
    assert.equal(
      (await api.request("/v1/apps/demo/native/events/v2/challenge", request))
        .status,
      404,
    );
  } finally {
    await mf.dispose();
  }
});

test("planRoutes rejects a signing key that is not lowercase hexadecimal", () => {
  assert.throws(
    () =>
      planRoutes(new Hono(), {} as D1Database, {
        apps: [],
        clock: Date.now,
        token: randomBytes(32).toString("hex"),
        secret: "A".repeat(64),
      }),
    /Invalid secret/,
  );
});
