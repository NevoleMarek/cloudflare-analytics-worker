import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { D1Database } from "@cloudflare/workers-types";
import { decodeJwt } from "jose";
import { weekOf } from "../src/schema";
import { local, startWorker } from "./local";

const noDatabase = {} as D1Database;

// Runs the real Turnstile verifier. Only Cloudflare's reply is replaced.
function website(t: TestContext, db: D1Database) {
  const demo = local(db);
  const { eventIds, planVersion, planDigest } = demo.input;
  const { mock: siteverify } = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ success: true, cdata: eventIds[0] }),
  );
  const post = (action: string, data: unknown) =>
    demo.post(action, data, "demo", "web");
  const input = { eventIds, planVersion, planDigest, token: "solved" };
  const enroll = (changes = {}) => post("enroll", { ...input, ...changes });
  return { demo, post, enroll, eventIds, siteverify };
}
async function firstGrant(response: Response) {
  const { grants } = (await response.json()) as { grants: { grant: string }[] };
  return grants[0].grant;
}

test("A web enrollment gets the environment siteverify proves, 401 for a refused token and 500 when the token was not judged", async (t) => {
  const { enroll, eventIds, siteverify } = website(t, noDatabase);
  const failure = (...codes: string[]) =>
    Response.json({ success: false, "error-codes": codes });
  const success = (cdata?: string, testing?: boolean) =>
    Response.json({
      success: true,
      cdata,
      metadata: { result_with_testing_key: testing },
    });
  for (const [name, reply, expected] of [
    ["real key", () => success(eventIds[0], false), "production"],
    ["testing key", () => success(undefined, true), "development"],
    ["cdata is another event ID", () => success(eventIds[1]), 401],
    ["invalid token", () => failure("invalid-input-response"), 401],
    ["used token", () => failure("timeout-or-duplicate"), 401],
    // The rest does not judge the token.
    ["real key without cdata", () => success(), 500],
    ["wrong secret", () => failure("invalid-input-secret"), 500],
    ["mixed codes", () => failure("bad-request", "timeout-or-duplicate"), 500],
    ["failure without a code", () => failure(), 500],
    ["reply is not JSON", () => new Response("<html>"), 500],
    ["siteverify is unreachable", () => assert.fail("offline"), 500],
  ] as const) {
    siteverify.mockImplementation(async () => reply());
    const response = await enroll();
    const actual =
      response.status === 200
        ? decodeJwt(await firstGrant(response)).environment
        : response.status;
    assert.equal(actual, expected, name);
  }
});

test("A web event counts under platform=web in the Worker's own week and stays out of default reports", async (t) => {
  const { db } = await startWorker(t);
  const { demo, post, enroll } = website(t, db);
  const grant = await firstGrant(await enroll());
  const submitted = await post("submit", { grant });
  assert.equal(submitted.status, 204);
  assert.equal(submitted.headers.get("Access-Control-Allow-Origin"), "*");
  const report = async (filter: string) =>
    (await demo.report("events/v2" + filter)).json();
  assert.deepEqual(await report(""), { rows: [] });
  assert.deepEqual(await report("?platform=web"), {
    rows: [
      {
        app: "demo",
        environment: "production",
        participationWeek: "2099-W01",
        platform: "web",
        appVersion: "0.0.0",
        planVersion: 1,
        counts: { opened: 1, saved_note: 0 },
      },
    ],
  });
});

test("The days around New Year belong to the ISO week that contains them", () => {
  for (const [day, week] of [
    ["2098-12-28", "2098-W52"],
    ["2098-12-29", "2099-W01"],
    ["2100-01-03", "2099-W53"],
    ["2100-01-04", "2100-W01"],
  ])
    assert.equal(weekOf(Date.parse(day)), week, day);
});

test("Web enrollment answers 400 unless it has one ID per plan event", async (t) => {
  const { enroll, eventIds } = website(t, noDatabase);
  assert.equal((await enroll({ eventIds: [eventIds[0]] })).status, 400);
});

test("The iOS challenge refuses the web platform", async () => {
  const { post, input } = local(noDatabase);
  const response = await post("challenge", { ...input, platform: "web" });
  assert.equal(response.status, 400);
});

test("A browser may send JSON to the web routes from any site", async () => {
  const { api } = local(noDatabase);
  const preflight = await api.request("/v1/apps/demo/web/events/v2/enroll", {
    method: "OPTIONS",
    headers: {
      Origin: "https://site.example",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type",
    },
  });
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "*");
  const allowed = preflight.headers.get("Access-Control-Allow-Headers");
  assert.equal(allowed, "content-type");
});
