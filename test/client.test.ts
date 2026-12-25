import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { D1Database } from "@cloudflare/workers-types";
import { AnalyticsClient } from "cloudflare-analytics-worker/client";
import { demoPlan } from "../examples/events";
import { local, startWorker } from "./local";

// Connects clients to the real routes. Storage, page and Turnstile are stand-ins.
function browser(t: TestContext, db: D1Database) {
  const { api, report } = local(db);
  const stored = new Map<string, string>();
  const window = new EventTarget();
  const site = {
    report,
    stored,
    window,
    steps: [] as string[],
    // Runs after each step took effect. It may throw or replace the reply.
    after: (_step: string): Response | void => {},
    full: false,
    open: () =>
      new AnalyticsClient(demoPlan, { url: "https://api.test", sitekey: "x" }),
    // Waits for all deliveries on this lock, but not for a forgotten challenge.
    settled: () =>
      navigator.locks.request(
        "analytics:demo",
        { signal: AbortSignal.timeout(10_000) },
        () => {},
      ),
  };
  const step = (name: string) => {
    site.steps.push(name);
    return site.after(name);
  };
  const element = { isConnected: true, style: {}, remove() {} };
  const document = { createElement: () => element, body: { appendChild() {} } };
  const turnstile = {
    render(_: unknown, options: Record<string, any>) {
      step("challenge");
      // After an opt-out only the client can end the challenge.
      if (stored.size) options.callback(options.cData);
    },
  };
  Object.assign(globalThis, { window, document, turnstile });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => stored.get(key) ?? null,
      removeItem: (key: string) => stored.delete(key),
      setItem(key: string, value: string) {
        if (site.full) throw new DOMException("full", "QuotaExceededError");
        stored.set(key, value);
      },
    },
  });
  t.mock.method(console, "debug", () => {});
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    // Cloudflare returns the cData the token was made for, here the token itself.
    if (url.endsWith("/siteverify")) {
      const cdata = (init.body as URLSearchParams).get("response");
      return Response.json({ success: true, cdata });
    }
    const reply = await api.request(url, init);
    return step(url.split("/").at(-1)!) ?? reply;
  });
  return site;
}

const lost = () => assert.fail("reply lost");
const status = (status: number) => () => new Response(null, { status });

test("Nothing happens before opt-in, then competing tabs and page loads retry each failed step and count each event once", async (t) => {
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
    ["enroll", lost, ["challenge", "enroll", "challenge", "enroll"]],
    ["submit", status(503), ["challenge", "enroll", "submit", "submit"]],
    ["submit", status(401), ["submit", "submit"]],
    ["none", lost, []],
  ] as const) {
    site.steps.length = 0;
    site.after = (step) => (step === failing ? reply() : undefined);
    second.record("saved_note");
    site.open();
    await site.settled();
    assert.deepEqual(site.steps, expected, failing);
  }
  const report = await site.report("events/v2?platform=web");
  assert.partialDeepStrictEqual(await report.json(), {
    rows: [{ counts: { opened: 1, saved_note: 1 } }],
  });
});

test("Opting out in another tab during a challenge, enrollment or submission erases storage, ends delivery and allows a new opt-in", async (t) => {
  const { db } = await startWorker(t);
  const site = browser(t, db);
  const steps = ["challenge", "enroll", "submit"];
  for (const moment of steps) {
    site.steps.length = 0;
    const [client, other] = [site.open(), site.open()];
    site.after = (step) => {
      if (step !== moment) return;
      other.disable();
      site.window.dispatchEvent(new Event("storage"));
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

test("With storage blocked and no page, as on a server, the client stays off and refuses an opt-in", (t) => {
  const site = browser(t, {} as D1Database);
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "document");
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
  for (const damaged of ["{", "null", "{}", '{"recorded":[],"grants":{}}']) {
    site.stored.set("analytics:demo:state", damaged);
    site.steps.length = 0;
    client.record("saved_note");
    await site.settled();
    const all = ["challenge", "enroll", "submit", "submit"];
    assert.deepEqual(site.steps, all, damaged);
  }
});
