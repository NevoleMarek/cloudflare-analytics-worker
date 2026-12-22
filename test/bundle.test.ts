import { randomBytes } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import wrangler from "../wrangler.json";
import { registry } from "../src/plans";
import { migrate } from "./local";

test("The bundled Worker rejects missing configuration and synthetic attestation", async () => {
  const bindings = {
    APPLE_TEAM_ID: "T".repeat(10),
    APPLE_BUNDLE_ID: "invalid.example",
    SIGNING_KEY: randomBytes(32).toString("hex"),
    REPORT_TOKEN: randomBytes(32).toString("hex"),
  };
  const options = (values: Record<string, string>) =>
    convertV4MiniflareOptions({
      port: 8923,
      host: "127.0.0.1",
      name: "local",
      modules: true,
      scriptPath: ".local/dist/index.js",
      compatibilityDate: wrangler.compatibility_date,
      compatibilityFlags: wrangler.compatibility_flags,
      d1Databases: ["DB"],
      bindings: values,
    });
  const mf = new Miniflare(options({}));
  const root = "http://localhost/v1/apps/" + registry.app;
  const plan = registry.plans[0];
  const post = (path: string, data: unknown) =>
    mf.dispatchFetch(root + "/native/events/v2/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  try {
    assert.equal((await post("challenge", {})).status, 503);
    await mf.setOptions(
      options({ ...bindings, REPORT_TOKEN: bindings.SIGNING_KEY }),
    );
    assert.equal(
      (await mf.dispatchFetch(root + "/report/events/v2")).status,
      503,
    );
    await mf.setOptions(options(bindings));
    await migrate(mf);
    assert.equal(
      (
        await mf.dispatchFetch(root + "/native/events/submit", {
          method: "POST",
        })
      ).status,
      404,
    );
    const denied = await mf.dispatchFetch(root + "/report/events/v2");
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.get("Cache-Control"), "no-store");
    const report = await mf.dispatchFetch(root + "/report/events/v2", {
      headers: { Authorization: "Bearer " + bindings.REPORT_TOKEN },
    });
    assert.equal(report.status, 200);
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7));
    const year = date.getUTCFullYear();
    const week =
      1 + Math.floor((date.getTime() - Date.UTC(year, 0, 1)) / 604800000);
    const eventIds = plan.slots.map(() => crypto.randomUUID());
    const response = await post("challenge", {
      eventIds,
      planVersion: plan.planVersion,
      planDigest: plan.planDigest,
      environment: "production",
      appVersion: "1.0.0",
      platform: "ios",
      participationWeek: year + "-W" + String(week).padStart(2, "0"),
    });
    assert.equal(response.status, 200);
    const { challenge } = (await response.json()) as { challenge: string };
    assert.equal(
      (
        await post("enroll", {
          challenge,
          eventIds,
          keyId: randomBytes(32).toString("base64"),
          attestation: "AQID",
        })
      ).status,
      401,
    );
  } finally {
    await mf.dispose();
  }
});
