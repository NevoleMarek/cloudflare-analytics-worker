import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import type { D1Database } from "@cloudflare/workers-types";
import worker from "../src/index";
import { registry } from "../src/plans";
import { hex, startWorker } from "./local";

const root = "http://localhost/v1/apps/" + registry.app;
const settings = {
  APPLE_TEAM_ID: "T".repeat(10),
  APPLE_BUNDLE_ID: "invalid.example",
  SIGNING_KEY: hex(),
  REPORT_TOKEN: hex(),
};

test("The Worker answers 503 when a setting is missing or both secrets are equal", async () => {
  const status = async (changes: Partial<typeof settings>) => {
    const env = { DB: {} as D1Database, ...settings, ...changes };
    const request = new Request(root + "/report/events/v2");
    return (await worker.fetch(request, env)).status;
  };
  assert.equal(await status({}), 401);
  for (const name of Object.keys(settings))
    assert.equal(await status({ [name]: undefined }), 503, name);
  assert.equal(await status({ REPORT_TOKEN: settings.SIGNING_KEY }), 503);
});

test("Only a Turnstile secret opens the web routes and lets both Apple settings stay blank", async () => {
  for (const [
    APPLE_TEAM_ID,
    APPLE_BUNDLE_ID,
    TURNSTILE_SECRET_KEY,
    expected,
  ] of [
    [settings.APPLE_TEAM_ID, settings.APPLE_BUNDLE_ID, "secret", 204],
    [settings.APPLE_TEAM_ID, settings.APPLE_BUNDLE_ID, "", 404],
    ["", "", "secret", 204],
    ["", "", "", 503],
    ["", settings.APPLE_BUNDLE_ID, "secret", 503],
    [settings.APPLE_TEAM_ID, "", "secret", 503],
  ] as const) {
    const changes = { APPLE_TEAM_ID, APPLE_BUNDLE_ID, TURNSTILE_SECRET_KEY };
    const env = { DB: {} as D1Database, ...settings, ...changes };
    const url = root + "/web/events/v2/enroll";
    const preflight = new Request(url, { method: "OPTIONS" });
    const { status } = await worker.fetch(preflight, env);
    assert.equal(status, expected, JSON.stringify(changes));
  }
});

test("The configured Worker requires the report token, forbids caching and rejects a synthetic attestation", async (t) => {
  const { worker, db } = await startWorker(t, settings);
  const denied = await worker.fetch(root + "/report/events/v2");
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get("Cache-Control"), "no-store");
  const report = await worker.fetch(root + "/report/events/v2", {
    headers: { Authorization: "Bearer " + settings.REPORT_TOKEN },
  });
  assert.equal(report.status, 200);

  const post = (action: string, data: unknown) =>
    worker.fetch(`${root}/native/events/v2/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  const [{ planVersion, planDigest, slots }] = registry.plans;
  const eventIds = slots.map(() => crypto.randomUUID());
  const response = await post("challenge", {
    eventIds,
    planVersion,
    planDigest,
    environment: "production",
    appVersion: "1.0.0",
    platform: "ios",
    participationWeek: await db
      .prepare("SELECT strftime('%G-W%V') AS week")
      .first("week"),
  });
  assert.equal(response.status, 200);
  const { challenge } = (await response.json()) as { challenge: string };
  const enrolled = await post("enroll", {
    challenge,
    eventIds,
    keyId: randomBytes(32).toString("base64"),
    attestation: "AQID",
  });
  assert.equal(enrolled.status, 401);
});
