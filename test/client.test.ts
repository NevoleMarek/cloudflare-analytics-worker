import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { D1Database } from "@cloudflare/workers-types";
import { AnalyticsClient } from "cloudflare-analytics-worker/client";
import { demoPlan } from "../examples/events";
import { local, startWorker } from "./local";

// Connects clients to the real routes. Storage, page and Turnstile are stand-ins.
function browser(t: TestContext, db: D1Database) {
  const demo = local(db);
  const stored = new Map<string, string>();
  const site = {
    stored,
    steps: [] as string[],
    // Runs after each step took effect. It may throw or replace the reply.
    after: (_step: string): Response | void => {},
    full: false,
    open: () =>
      new AnalyticsClient(demoPlan, {
        url: "https://worker.example",
        sitekey: "test",
      }),
    // Deliveries queue on the same lock, so this waits for all of them.
    settled: () => navigator.locks.request("analytics:demo", () => {}),
    async counts() {
      const report = await demo.report("events/v2?platform=web");
      const { rows } = (await report.json()) as { rows: { counts: unknown }[] };
      return rows.map((row) => row.counts);
    },
  };
  const step = (name: string) => {
    site.steps.push(name);
    return site.after(name);
  };
  const localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    removeItem: (key: string) => stored.delete(key),
    setItem(key: string, value: string) {
      if (site.full) throw new DOMException("full", "QuotaExceededError");
      stored.set(key, value);
    },
  };
  const element = { isConnected: true, remove() {} };
  const document = { createElement: () => element, body: { appendChild() {} } };
  const turnstile = {
    render(
      _: unknown,
      options: { cData: string; callback(token: string): void },
    ) {
      step("challenge");
      options.callback(options.cData);
    },
  };
  for (const [name, value] of Object.entries({
    localStorage,
    document,
    turnstile,
  }))
    Object.defineProperty(globalThis, name, { configurable: true, value });
  t.mock.method(console, "debug", () => {});
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    // Cloudflare returns the cData the token was made for, here the token itself.
    if (url.endsWith("/siteverify")) {
      const { response } = JSON.parse(init.body as string);
      return Response.json({ success: true, cdata: response });
    }
    const reply = await demo.api.request(url, init);
    return step(url.split("/").at(-1)!) ?? reply;
  });
  return site;
}

const lost = () => assert.fail("reply lost");
const unavailable = () => new Response(null, { status: 503 });

test("Nothing happens before opt-in, then two tabs count each event once and retry a failed step once per event", async (t) => {
  const { db } = await startWorker(t);
  const site = browser(t, db);
  const [first, second] = [site.open(), site.open()];
  first.record("saved_note");
  // @ts-expect-error An event outside the plan must not compile.
  first.record("saved_draft");
  await site.settled();
  assert.deepEqual([site.steps, site.stored.size], [[], 0]);

  site.after = lost;
  first.enable();
  await site.settled();
  assert.deepEqual(site.steps, ["challenge"]);
  for (const [failing, reply, expected] of [
    ["enroll", lost, ["challenge", "enroll"]],
    ["enroll", unavailable, ["challenge", "enroll"]],
    ["submit", lost, ["challenge", "enroll", "submit"]],
    ["submit", unavailable, ["submit"]],
    ["none", lost, ["submit", "submit"]],
    ["none", lost, []],
  ] as const) {
    site.steps.length = 0;
    site.after = (step) => (step === failing ? reply() : undefined);
    second.record("saved_note");
    await site.settled();
    assert.deepEqual(site.steps, expected, failing);
  }
  assert.deepEqual(await site.counts(), [{ opened: 1, saved_note: 1 }]);
});

test("Opting out during a challenge, enrollment or submission erases storage, ends delivery and allows a new opt-in", async (t) => {
  const { db } = await startWorker(t);
  const site = browser(t, db);
  const steps = ["challenge", "enroll", "submit"];
  for (const moment of steps) {
    site.steps.length = 0;
    const client = site.open();
    site.after = (step) => {
      if (step === moment) client.disable();
    };
    client.enable();
    await site.settled();
    client.record("saved_note");
    const until = steps.slice(0, steps.indexOf(moment) + 1);
    assert.deepEqual([site.steps, site.stored.size], [until, 0], moment);

    site.steps.length = 0;
    site.after = () => {};
    client.enable();
    await site.settled();
    assert.deepEqual(site.steps, steps, moment);
    client.disable();
  }
});

test("Blocked storage keeps the client off and refuses an opt-in", (t) => {
  const site = browser(t, {} as D1Database);
  Object.defineProperty(globalThis, "localStorage", {
    get() {
      throw new DOMException("blocked", "SecurityError");
    },
  });
  const client = site.open();
  client.record("saved_note");
  assert.equal(client.enabled, false);
  assert.throws(() => client.enable(), { name: "SecurityError" });
  assert.throws(() => client.disable(), { name: "SecurityError" });
});

test("Full or damaged storage never breaks the site, and collection recovers", async (t) => {
  const { db } = await startWorker(t);
  const site = browser(t, db);
  const client = site.open();
  site.full = true;
  assert.throws(() => client.enable(), { name: "QuotaExceededError" });
  assert.equal(client.enabled, false);
  site.full = false;
  client.enable();
  site.full = true;
  client.record("saved_note");
  await site.settled();
  site.full = false;
  for (const damaged of ["{", "null", "{}", '{"queue":[],"grants":{}}']) {
    site.stored.set("analytics:demo:state", damaged);
    site.steps.length = 0;
    client.record("saved_note");
    await site.settled();
    const all = ["challenge", "enroll", "submit", "submit"];
    assert.deepEqual(site.steps, all, damaged);
  }
});
