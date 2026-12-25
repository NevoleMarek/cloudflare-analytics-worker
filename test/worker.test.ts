import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import type { D1Database } from "@cloudflare/workers-types";
import worker from "../src/index";
import { registry } from "../src/plans";
import { hex, site, startWorker } from "./local";

const root = "http://localhost/v1/apps/" + registry.app;
const settings = {
  APPLE_TEAM_ID: "T".repeat(10),
  APPLE_BUNDLE_ID: "invalid.example",
  SIGNING_KEY: hex(),
  REPORT_TOKEN: hex(),
};
const json = (data: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: site },
  body: JSON.stringify(data),
});

test("Settings decide which routes exist, and the Worker answers 503 if one is missing or invalid", async () => {
  const web = { WEB_ORIGINS: site };
  const noApple = { APPLE_TEAM_ID: "", APPLE_BUNDLE_ID: "" };
  const limiter = { limit: async () => ({ success: true }) };
  // Empty requests get 422 and 400 where their routes exist.
  for (const [changes, ...expected] of [
    ...Object.keys(settings).map((name) => [{ [name]: undefined }, 503, 503]),
    [{ REPORT_TOKEN: settings.SIGNING_KEY }, 503, 503],
    [{}, 404, 400],
    [{ WEB_ORIGINS: `http://localhost:3000, ${site}` }, 422, 400],
    [{ ...web, ...noApple }, 422, 404],
    [noApple, 503, 503],
    [{ ...web, APPLE_TEAM_ID: "" }, 503, 503],
    [{ ...web, APPLE_BUNDLE_ID: "" }, 503, 503],
    [{ ...web, WEB_LIMITER: undefined }, 503, 503],
    [{ WEB_ORIGINS: "https://*.site.example" }, 503, 503],
    [{ WEB_ORIGINS: `${site}/` }, 503, 503],
    [{ WEB_ORIGINS: "ftp://site.example" }, 503, 503],
  ] as [object, number, number][]) {
    const DB = {} as D1Database;
    const env = { DB, WEB_LIMITER: limiter, ...settings, ...changes };
    const actual = [];
    for (const path of ["/web/events/v2", "/native/events/v2/challenge"]) {
      const request = new Request(root + path, json({}));
      actual.push((await worker.fetch(request, env)).status);
    }
    assert.deepEqual(actual, expected, JSON.stringify(changes));
  }
});

test("The configured rate limiter stops a burst from one address", async (t) => {
  const { worker } = await startWorker(t, { ...settings, WEB_ORIGINS: site });
  let status = 422;
  // The local limiter allows 100 per clock minute, and a burst may cross one.
  for (let sent = 0; sent < 201 && status === 422; sent++)
    ({ status } = await worker.fetch(root + "/web/events/v2", json({})));
  assert.equal(status, 429);
});

test("The configured Worker requires the report token, forbids caching, counts a web event and rejects a synthetic attestation", async (t) => {
  const { worker, db } = await startWorker(t, {
    ...settings,
    WEB_ORIGINS: site,
  });
  const denied = await worker.fetch(root + "/report/events/v2");
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get("Cache-Control"), "no-store");
  const report = await worker.fetch(root + "/report/events/v2", {
    headers: { Authorization: "Bearer " + settings.REPORT_TOKEN },
  });
  assert.equal(report.status, 200);

  const post = (path: string, data: unknown) =>
    worker.fetch(`${root}/${path}`, json(data));
  const [{ planVersion, planDigest, slots }] = registry.plans;
  const eventIds = slots.map(() => crypto.randomUUID());
  const participationWeek = await db
    .prepare("SELECT strftime('%G-W%V') AS week")
    .first("week");
  const cohort = { participationWeek, planVersion, planDigest };
  const event = { ...cohort, key: slots[0].key, eventId: eventIds[0] };
  assert.equal((await post("web/events/v2", event)).status, 204);

  const response = await post("native/events/v2/challenge", {
    ...cohort,
    eventIds,
    environment: "production",
    appVersion: "1.0.0",
    platform: "ios",
  });
  assert.equal(response.status, 200);
  const { challenge } = (await response.json()) as { challenge: string };
  const enrolled = await post("native/events/v2/enroll", {
    challenge,
    eventIds,
    keyId: randomBytes(32).toString("base64"),
    attestation: "AQID",
  });
  assert.equal(enrolled.status, 401);
});
