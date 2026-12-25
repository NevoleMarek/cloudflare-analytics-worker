import assert from "node:assert/strict";
import test from "node:test";
import type { D1Database } from "@cloudflare/workers-types";
import { local, site, startWorker } from "./local";

const noDatabase = {} as D1Database;

function website(db: D1Database) {
  const demo = local(db);
  const { participationWeek, planVersion, planDigest, eventIds } = demo.input;
  const cohort = { participationWeek, planVersion, planDigest };
  const event = { ...cohort, key: "opened", eventId: eventIds[0] };
  const send = (body: string, headers = {}, method = "POST") =>
    demo.api.request("/v1/apps/demo/web/events/v2", {
      method,
      headers: { "Content-Type": "application/json", Origin: site, ...headers },
      ...(method === "POST" && { body }),
    });
  const post = (changes = {}, headers = {}) =>
    send(JSON.stringify({ ...event, ...changes }), headers);
  return { ...demo, send, post, eventIds };
}

test("A web event is refused before it reaches the database, with 422 only if it can never count", async (t) => {
  const { send, post, limiter } = website(noDatabase);
  for (const [name, request, status] of [
    ["accepted, so it needs the database", () => post(), 500],
    ["not JSON", () => send("{"), 422],
    ["extra field", () => post({ platform: "ios" }), 422],
    ["event outside the plan", () => post({ key: "constructor" }), 422],
    ["expired week", () => post({ participationWeek: "2097-W52" }), 422],
    ["future week", () => post({ participationWeek: "2099-W02" }), 404],
    ["unregistered version", () => post({ planVersion: 3 }), 404],
    ["other digest", () => post({ planDigest: "0".repeat(64) }), 404],
    ["over 1 KB", () => post({ key: "x".repeat(1024) }), 413],
    ["form", () => post({}, { "Content-Type": "text/plain" }), 415],
  ] as const)
    assert.equal((await request()).status, status, name);

  t.mock.method(limiter, "limit", async () => ({ success: false }));
  assert.equal((await send("{")).status, 429);
  for (const Origin of ["https://other.example", `${site}.example`, "null", ""])
    assert.equal((await post({}, { Origin })).status, 403, Origin);
});

test("Web events count once, by the environment of their origin, and stay out of default reports", async (t) => {
  const { db } = await startWorker(t);
  const { post, report, eventIds } = website(db);
  const local = { Origin: "http://localhost:3000" };
  for (const [changes, headers, status] of [
    [{}, {}, 204],
    [{}, {}, 204],
    [{ key: "saved_note" }, {}, 422],
    [{ key: "saved_note", eventId: eventIds[1] }, local, 204],
  ] as const)
    assert.equal((await post(changes, headers)).status, status);
  const rows = async (filter = "") =>
    (await report("events/v2" + filter)).json();
  assert.deepEqual(await rows(), { rows: [] });
  const web = "?platform=web&appVersion=0.0.0&participationWeek=2099-W01";
  for (const [environment, counts] of [
    ["production", { opened: 1, saved_note: 0 }],
    ["development", { opened: 0, saved_note: 1 }],
  ] as const) {
    const actual = await rows(`${web}&environment=${environment}`);
    assert.partialDeepStrictEqual(actual, { rows: [{ counts }] });
  }
});

test("The rate limit counts an IPv4 address, an IPv6 /64 network, or all requests without an address together", async (t) => {
  const { post, limiter } = website(noDatabase);
  const { mock } = t.mock.method(limiter, "limit");
  const distinct = async (...addresses: string[]) => {
    mock.resetCalls();
    for (const address of addresses)
      await post({}, address && { "CF-Connecting-IP": address });
    return new Set(mock.calls.map((call) => call.arguments[0].key)).size;
  };
  const network = ["2001:db8::1", "2001:db8::2", "2001:db8:0:0:1::"];
  assert.equal(await distinct(...network), 1);
  const others = ["2001:db8:0:1::1", "2001:db8::2:2:3:4:5"];
  assert.equal(await distinct(network[0], ...others), 3);
  assert.equal(await distinct("192.0.2.1", "192.0.2.2"), 2);
  assert.equal(await distinct("", ""), 1);
});

test("The iOS challenge refuses the web platform", async () => {
  const { post, input } = local(noDatabase);
  const response = await post("challenge", { ...input, platform: "web" });
  assert.equal(response.status, 400);
});

test("A listed site may send JSON from a browser", async () => {
  const asks = { "Access-Control-Request-Headers": "content-type" };
  const { headers } = await website(noDatabase).send("", asks, "OPTIONS");
  assert.equal(headers.get("Access-Control-Allow-Origin"), site);
  assert.equal(headers.get("Access-Control-Allow-Headers"), "content-type");
});
