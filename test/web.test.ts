import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { D1Database } from "@cloudflare/workers-types";
import { decodeJwt } from "jose";
import { local, startWorker } from "./local";

const noDatabase = {} as D1Database;

// Runs the real Turnstile verifier. Only Cloudflare's reply is replaced.
function website(t: TestContext, db: D1Database) {
  const demo = local(db);
  const { eventIds, planVersion, planDigest } = demo.input;
  const solved = { success: true, cdata: eventIds[0] };
  const siteverify = { reply: () => Response.json(solved) };
  t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
    const sent = JSON.parse(init.body as string);
    assert.deepEqual(sent, { secret: "turnstile", response: "solved" });
    return siteverify.reply();
  });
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

test("Siteverify's reply decides the environment of a web enrollment, refuses it with 401 or fails it with 500", async (t) => {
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
    ["its first event ID", () => success(eventIds[0]), "production"],
    ["a real key", () => success(eventIds[0], false), "production"],
    ["a testing key", () => success(undefined, true), "development"],
    ["another event ID", () => success(eventIds[1]), 401],
    ["a bad token", () => failure("invalid-input-response"), 401],
    ["a used token", () => failure("timeout-or-duplicate"), 401],
    // The rest does not judge the token.
    ["no cdata", () => success(), 500],
    ["a wrong secret", () => failure("invalid-input-secret"), 500],
    [
      "a mixed failure",
      () => failure("invalid-input-response", "internal-error"),
      500,
    ],
    ["no error code", () => failure(), 500],
    ["not JSON", () => new Response("<html>"), 500],
    ["unreachable", () => assert.fail("offline"), 500],
  ] as const) {
    siteverify.reply = reply;
    const response = await enroll();
    const actual =
      response.status === 200
        ? decodeJwt(await firstGrant(response)).environment
        : response.status;
    assert.equal(actual, expected, name);
    const origin = response.headers.get("Access-Control-Allow-Origin");
    assert.equal(origin, "*", name);
  }
});

test("A web event counts under platform=web in the Worker's own week and stays out of default reports", async (t) => {
  const { db } = await startWorker(t);
  const { demo, post, enroll } = website(t, db);
  const grant = await firstGrant(await enroll());
  assert.equal((await post("submit", { grant })).status, 204);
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

test("Web enrollments around New Year belong to the ISO week that contains the day", async (t) => {
  const { demo, enroll } = website(t, noDatabase);
  for (const [day, week] of [
    ["2098-12-28", "2098-W52"],
    ["2098-12-29", "2099-W01"],
    ["2099-12-31", "2099-W53"],
    ["2100-01-03", "2099-W53"],
    ["2100-01-04", "2100-W01"],
  ]) {
    demo.clock.now = Date.parse(day);
    const grant = await firstGrant(await enroll());
    assert.equal(decodeJwt(grant).participationWeek, week, day);
  }
});

test("Web enrollment needs one ID per plan event, iOS challenges refuse web, and an app without a verifier has no web routes", async (t) => {
  const { demo, enroll, eventIds } = website(t, noDatabase);
  assert.equal((await enroll({ eventIds: [eventIds[0]] })).status, 400);
  const challenge = { ...demo.input, platform: "web" };
  assert.equal((await demo.post("challenge", challenge)).status, 400);
  for (const action of ["enroll", "submit"])
    for (const method of ["OPTIONS", "POST"]) {
      const path = `/v1/apps/other/web/events/v2/${action}`;
      const { status } = await demo.api.request(path, { method });
      assert.equal(status, 404, `${method} ${action}`);
    }
});
