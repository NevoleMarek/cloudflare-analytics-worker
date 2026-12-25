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
const json = (data: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(data),
});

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

test("The Turnstile secret opens the web routes, and without Apple settings a web-only Worker has no iOS routes", async (t) => {
  const [{ planVersion, planDigest, slots }] = registry.plans;
  const eventIds = slots.map(() => crypto.randomUUID());
  const web = { planVersion, planDigest, eventIds, token: "solved" };
  const siteverify = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ success: true, cdata: eventIds[0] }),
  );
  const turnstile = { TURNSTILE_SECRET_KEY: "secret" };
  const noApple = { APPLE_TEAM_ID: "", APPLE_BUNDLE_ID: "" };
  // An empty iOS challenge request gets 400 where its route exists.
  for (const [changes, ...expected] of [
    [turnstile, 200, 400],
    [{ TURNSTILE_SECRET_KEY: "" }, 404, 400],
    [{ ...turnstile, ...noApple }, 200, 404],
    [noApple, 503, 503],
    [{ ...turnstile, APPLE_TEAM_ID: "" }, 503, 503],
    [{ ...turnstile, APPLE_BUNDLE_ID: "" }, 503, 503],
  ] as const) {
    const env = { DB: {} as D1Database, ...settings, ...changes };
    const status = async (path: string, data: unknown) =>
      (await worker.fetch(new Request(root + path, json(data)), env)).status;
    const actual = [
      await status("/web/events/v2/enroll", web),
      await status("/native/events/v2/challenge", {}),
    ];
    assert.deepEqual(actual, expected, JSON.stringify(changes));
  }
  const [url, init] = siteverify.mock.calls[0].arguments;
  const endpoint = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
  assert.equal(url, endpoint);
  const form = await new Request(url, init).formData();
  assert.equal(form.get("secret"), "secret");
  assert.equal(form.get("response"), "solved");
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
    worker.fetch(`${root}/native/events/v2/${action}`, json(data));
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
