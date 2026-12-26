import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { D1Database } from "@cloudflare/workers-types";
import { AnalyticsClient } from "cloudflare-analytics-worker/client";
import { demoPlan } from "../examples/events";
import { local, site as Origin, startWorker } from "./local";

const optInKey = "analytics:demo";
// Already the next day at the end of a UTC day.
process.env.TZ = "Pacific/Kiritimati";

// Connects clients to the real routes. Storage and page are stand-ins.
function browser(t: TestContext, db?: D1Database) {
  const { api, report, clock } = local(db);
  t.mock.timers.enable({ apis: ["Date"], now: clock.now });
  // Like the browser's, it lists only stored items as its keys.
  const storage = new (class {
    [key: string]: any;
    getItem(key: string) {
      return this[key] ?? null;
    }
    removeItem(key: string) {
      delete this[key];
    }
    setItem(key: string, value: string) {
      if (site.full) throw new DOMException("full", "QuotaExceededError");
      this[key] = value;
    }
  })();
  const window = new EventTarget();
  const site = {
    report,
    window,
    // Bodies and privacy options sent since the last call.
    sent: [] as Record<string, unknown>[],
    keys: () => site.sent.splice(0).map(({ key }) => key),
    // Runs after each request took effect. It may throw or replace the reply.
    after: (_key: unknown): Response | void => {},
    full: false,
    open: () => new AnalyticsClient(demoPlan, { url: "https://api.test" }),
    settled: () => navigator.locks.request(optInKey, () => {}),
    stored: () => Object.keys(storage).length,
  };
  Object.assign(globalThis, { window });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: storage,
  });
  t.mock.method(console, "debug", () => {});
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const headers = { ...init.headers, Origin };
    const reply = await api.request(url, { ...init, headers });
    const body = JSON.parse(init.body as string);
    const { credentials, referrerPolicy } = init;
    site.sent.push({ ...body, credentials, referrerPolicy });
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
  assert.deepEqual([site.keys(), site.stored()], [[], 0]);

  first.enable();
  const both = ["opened", "saved_note"];
  const refused = [...both, "saved_note"];
  for (const [name, reply, expected] of [
    ["lost", () => assert.fail("reply lost"), ["opened", "opened", "opened"]],
    ["rate limited", status(429), ["opened", "opened"]],
    ["blocked by Cloudflare", status(403), [...both, ...both]],
    ["plan not registered", status(404), [...both, ...both]],
    ["refused", (key) => status(key === "opened" ? 422 : 503)(), refused],
    ["delivered", () => {}, ["saved_note"]],
    ["finished", () => {}, []],
  ] as [string, typeof site.after, string[]][]) {
    site.after = reply;
    second.record("saved_note");
    site.window.dispatchEvent(new Event("storage"));
    site.open().enable();
    await site.settled();
    assert.deepEqual(site.keys(), expected, name);
  }
  const report = await site.report("events/v2?platform=web");
  assert.partialDeepStrictEqual(await report.json(), {
    rows: [{ counts: { opened: 1, saved_note: 1 } }],
  });
});

test("Events keep the UTC ISO week and plan of the opt-in, even on a site with a newer plan", async (t) => {
  const site = browser(t);
  site.after = status(503);
  const newer = {
    ...demoPlan,
    planVersion: 2,
    participationKey: "saved_note",
    slots: [...demoPlan.slots, { key: "added" }],
  } as const;
  for (const [day, participationWeek] of [
    ["2024-12-30", "2025-W01"],
    ["2027-01-03T23:59:59.999Z", "2026-W53"],
    ["2027-01-04", "2027-W01"],
  ]) {
    t.mock.timers.setTime(Date.parse(day));
    const client = site.open();
    client.enable();
    await site.settled();
    const before = site.sent.length;
    t.mock.timers.setTime(Date.UTC(2027, 5, 1));
    const updated = new AnalyticsClient(newer, { url: "https://api.test" });
    updated.record("added");
    await site.settled();
    const { planVersion, planDigest } = demoPlan;
    const event = { participationWeek, planVersion, planDigest, key: "opened" };
    const privacy = { credentials: "omit", referrerPolicy: "no-referrer" };
    assert(before && site.sent.length > before, day);
    for (const { eventId, ...body } of site.sent.splice(0))
      assert.deepEqual(body, { ...event, ...privacy }, day);
    client.disable();
  }
});

test("Opting out during a request erases storage and ends delivery, and a new opt-in starts afresh", async (t) => {
  const site = browser(t);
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
      assert.equal(site.stored(), again ? 2 : 0);
      client.disable();
    }
  }
  // A write from this tab can land after an opt-out in another one.
  localStorage.setItem(`${optInKey}:opened`, "sent");
  localStorage.setItem(`${optInKey}2`, "the opt-in of another app");
  site.window.dispatchEvent(new Event("storage"));
  assert.deepEqual(Object.keys(localStorage), [`${optInKey}2`]);
});

test("With storage blocked and no page, as on a server, the client stays off and refuses an opt-in", (t) => {
  const site = browser(t);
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

test("Full or damaged storage never breaks the site, and collection recovers", async (t) => {
  const site = browser(t);
  site.after = status(204);
  const client = site.open();
  site.full = true;
  assert.throws(() => client.enable(), { name: "QuotaExceededError" });
  assert.deepEqual([client.enabled, site.stored()], [false, 0]);
  site.full = false;
  client.enable();
  site.full = true;
  client.record("saved_note");
  await site.settled();
  site.full = false;
  site.keys();
  client.record("saved_note");
  await site.settled();
  assert.deepEqual(site.keys(), ["opened", "saved_note"]);
  for (const damaged of ["{", "{}"]) {
    localStorage.setItem(optInKey, damaged);
    assert.equal(client.enabled, false, damaged);
  }
});
