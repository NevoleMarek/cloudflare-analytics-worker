import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { D1Database } from "@cloudflare/workers-types";
import { AnalyticsClient } from "cloudflare-analytics-worker/client";
import { demoPlan } from "../examples/events";
import { local, site as Origin, startWorker } from "./local";

const noDatabase = {} as D1Database;
const [optInKey, recordedKey] = ["analytics:demo", "analytics:demo:recorded"];

// Connects clients to the real routes. Storage and page are stand-ins.
function browser(t: TestContext, db: D1Database) {
  const { api, report, clock } = local(db);
  t.mock.timers.enable({ apis: ["Date"], now: clock.now });
  const stored = new Map<string, string>();
  const window = new EventTarget();
  const site = {
    report,
    stored,
    window,
    // The bodies sent since the last call.
    sent: [] as Record<string, unknown>[],
    keys: () => site.sent.splice(0).map(({ key }) => key),
    // Runs after each request took effect. It may throw or replace the reply.
    after: (_key: unknown): Response | void => {},
    full: false,
    open: () => new AnalyticsClient(demoPlan, { url: "https://api.test" }),
    settled: () => navigator.locks.request(optInKey, () => {}),
  };
  Object.assign(globalThis, { window });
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
    const headers = { ...init.headers, Origin };
    const reply = await api.request(url, { ...init, headers });
    const body = JSON.parse(init.body as string);
    site.sent.push(body);
    return site.after(body.key) ?? reply;
  });
  return site;
}

const status = (status: number) => () => new Response(null, { status });

test("Nothing happens before opt-in, then competing tabs and page loads retry each failure and count each event once", async (t) => {
  const { db } = await startWorker(t);
  const site = browser(t, db);
  const [first, second] = [site.open(), site.open()];
  first.record("saved_note");
  // @ts-expect-error An event outside the plan must not compile.
  first.record("saved_draft");
  await site.settled();
  assert.deepEqual([site.keys(), site.stored.size], [[], 0]);

  first.enable();
  const both = ["opened", "saved_note"];
  for (const [name, reply, expected] of [
    ["lost", () => assert.fail("reply lost"), ["opened", "opened", "opened"]],
    ["rate limited", status(429), ["opened", "opened"]],
    ["blocked by Cloudflare", status(403), [...both, ...both]],
    ["plan not registered", status(404), [...both, ...both]],
    ["delivered", () => {}, both],
    ["finished", () => {}, []],
  ] as const) {
    site.after = reply;
    second.record("saved_note");
    site.open();
    await site.settled();
    assert.deepEqual(site.keys(), expected, name);
  }
  const report = await site.report("events/v2?platform=web");
  assert.partialDeepStrictEqual(await report.json(), {
    rows: [{ counts: { opened: 1, saved_note: 1 } }],
  });
});

test("Events keep the UTC ISO week and plan of the opt-in, even on a site with a newer plan", async (t) => {
  const site = browser(t, noDatabase);
  site.after = status(503);
  const newer = {
    ...demoPlan,
    planVersion: 2,
    participationKey: "saved_note",
    slots: [...demoPlan.slots, { key: "added" }],
  } as const;
  for (const [day, participationWeek] of [
    ["2024-12-29T23:59:59.999Z", "2024-W52"],
    ["2024-12-30", "2025-W01"],
    ["2027-01-03T23:59:59.999Z", "2026-W53"],
    ["2027-01-04", "2027-W01"],
  ]) {
    t.mock.timers.setTime(Date.parse(day));
    const client = site.open();
    client.enable();
    await site.settled();
    t.mock.timers.setTime(Date.UTC(2027, 5, 1));
    const updated = new AnalyticsClient(newer, { url: "https://api.test" });
    updated.record("added");
    await site.settled();
    const { planVersion, planDigest } = demoPlan;
    const sent = { participationWeek, planVersion, planDigest, key: "opened" };
    assert.equal(site.sent.length, 3, day);
    for (const { eventId, ...body } of site.sent.splice(0))
      assert.deepEqual(body, sent, day);
    client.disable();
  }
});

test("Opting out during a request erases storage and ends delivery, and a new opt-in starts afresh", async (t) => {
  const site = browser(t, noDatabase);
  const [client, other] = [site.open(), site.open()];
  for (const tab of [client, other]) {
    for (const again of [false, true]) {
      site.after = () => {
        site.after = status(204);
        tab.disable();
        if (again) tab.enable();
        return status(204)();
      };
      client.enable();
      client.record("saved_note");
      await site.settled();
      await site.settled();
      const ids = new Set(site.sent.map(({ eventId }) => eventId));
      const expected = again ? ["opened", "opened"] : ["opened"];
      assert.deepEqual([site.keys(), ids.size], [expected, expected.length]);
      assert.equal(site.stored.size, again ? 2 : 0);
      client.disable();
    }
  }
  // A write from this tab can land after an opt-out in another one.
  site.stored.set(recordedKey, "[]");
  site.window.dispatchEvent(new Event("storage"));
  assert.equal(site.stored.size, 0);
});

test("With storage blocked and no page, as on a server, the client stays off and refuses an opt-in", (t) => {
  const site = browser(t, noDatabase);
  Reflect.deleteProperty(globalThis, "window");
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

test("An event refused with 422 is dropped and does not block the next one", async (t) => {
  const site = browser(t, noDatabase);
  site.after = (key) => status(key === "opened" ? 422 : 204)();
  site.open().enable();
  site.open().record("saved_note");
  await site.settled();
  assert.deepEqual(site.keys(), ["opened", "saved_note"]);
});

test("Full or damaged storage never breaks the site, and collection recovers", async (t) => {
  const site = browser(t, noDatabase);
  site.after = status(204);
  const client = site.open();
  site.full = true;
  assert.throws(() => client.enable(), { name: "QuotaExceededError" });
  assert.deepEqual([client.enabled, site.stored.size], [false, 0]);
  site.full = false;
  client.enable();
  site.full = true;
  client.record("saved_note");
  await site.settled();
  site.full = false;
  for (const damaged of ["{", "null", "{}", "[1]"]) {
    site.stored.set(recordedKey, damaged);
    site.keys();
    client.record("saved_note");
    await site.settled();
    assert.deepEqual(site.keys(), ["opened", "saved_note"], damaged);
  }
  for (const damaged of ["{", "null", "{}", "1"])
    assert.equal(site.stored.set(optInKey, damaged) && client.enabled, false);
});
