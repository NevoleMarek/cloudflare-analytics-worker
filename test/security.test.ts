import test from "node:test";
import assert from "node:assert/strict";
import type { D1Database } from "@cloudflare/workers-types";
import { appleVerifier, planRoutes } from "cloudflare-analytics-worker/server";
import { Hono } from "hono";
import recorded from "./attestation.json";
import { local, startWorker } from "./local";

const noDatabase = {} as D1Database;

test("Enrollment binds app and IDs, grants need their own signature and challenges last one day", async () => {
  const demo = local(noDatabase);
  const proof = { ...demo.proof, challenge: await demo.challenge() };
  assert.equal((await demo.post("enroll", proof, "other")).status, 401);
  assert.equal(
    (
      await demo.post("enroll", {
        ...proof,
        eventIds: proof.eventIds.toReversed(),
      })
    ).status,
    401,
  );
  const { grants } = await demo.issue();
  const [grant, other] = grants.map((item) => item.grant.split("."));
  const forged = [grant[0], grant[1], other[2]].join(".");
  assert.equal((await demo.post("submit", { grant: forged })).status, 401);
  demo.clock.now += 86_400_000 - 1;
  assert.equal((await demo.post("enroll", proof)).status, 200);
  demo.clock.now += 1;
  assert.equal((await demo.post("enroll", proof)).status, 401);
});

test("A grant and its receipt expire together, one year after the week ends", async (t) => {
  const { worker, db } = await startWorker(t);
  const demo = local(db);
  // ISO week 2099-W01 ends at midnight UTC on January 5.
  const expiry = Date.UTC(2100, 0, 5);
  const { grants, expiresAt } = await demo.issue();
  assert.equal(expiresAt, expiry / 1000);
  for (const [now, { grant }, status, receipts] of [
    [expiry - 1, grants[0], 204, 1],
    [expiry, grants[1], 401, 0],
  ] as const) {
    demo.clock.now = now;
    assert.equal((await demo.post("submit", { grant })).status, status);
    // The daily job purges expired receipts.
    await worker.scheduled({
      cron: "10 0 * * *",
      scheduledTime: new Date(now),
    });
    assert.equal(
      await db.prepare("SELECT count(*) AS n FROM receipts").first("n"),
      receipts,
      new Date(now).toISOString(),
    );
  }
  const report = (await (await demo.report()).json()) as {
    rows: { counts: unknown }[];
  };
  assert.deepEqual(report.rows[0].counts, { opened: 1, saved_note: 0 });
});

test("D1 stores nothing for a grant its own clock considers expired or when the count fails", async (t) => {
  const { db } = await startWorker(t);
  const demo = local(db);
  const rejects = async (grant: string, status: number) => {
    assert.equal((await demo.post("submit", { grant })).status, status);
    for (const table of ["receipts", "planTotals"])
      assert.equal(
        await db.prepare(`SELECT count(*) AS n FROM ${table}`).first("n"),
        0,
        `${table} after ${status}`,
      );
  };
  const current = await demo.issue();
  demo.clock.now = Date.UTC(2020, 0, 2);
  const expired = await demo.issue({
    ...demo.input,
    participationWeek: "2020-W01",
  });
  await rejects(expired.grants[0].grant, 401);
  demo.clock.now = Date.UTC(2099, 0, 1);
  await db.exec(
    "CREATE TRIGGER fail_count BEFORE INSERT ON planTotals BEGIN SELECT RAISE(ABORT,'forced'); END;",
  );
  await rejects(current.grants[0].grant, 500);
});

test("Invalid JSON returns 400, an oversized stream without Content-Length returns 413 and the longest attestation reaches the verifier", async () => {
  const demo = local(noDatabase);
  const send = (body: BodyInit) =>
    demo.api.request("/v1/apps/demo/native/events/v2/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit);
  assert.equal((await send("{")).status, 400);
  const oversized = JSON.stringify({ grant: "x".repeat(4096) });
  assert.equal(
    (await send(new Blob([oversized]).stream() as BodyInit)).status,
    413,
  );
  const challenge = await demo.challenge();
  const attestation = "A".repeat(24_576);
  assert.equal(
    (await demo.post("enroll", { ...demo.proof, challenge, attestation }))
      .status,
    401,
  );
});

test("planRoutes rejects a signing key that is not lowercase hexadecimal", () => {
  assert.throws(
    () =>
      planRoutes(new Hono(), noDatabase, {
        apps: [],
        clock: Date.now,
        token: "",
        secret: "A".repeat(64),
      }),
    /Invalid secret/,
  );
});

test("A recorded production attestation is accepted only for its app and environment, until its certificate expires", () => {
  const app = {
    teamIdentifier: "V8H6LQ9448",
    bundleIdentifier: "io.uebelacker.AppAttestExample",
  };
  const expiry = Date.UTC(2024, 11, 21, 12, 42, 56);
  const accepts = (identity = app, environment = "production", now = expiry) =>
    appleVerifier(identity).enroll(recorded, environment, now) !== null;
  assert.equal(accepts(), true);
  assert.equal(accepts(app, "production", expiry + 1), false, "expired");
  assert.equal(accepts(app, "development"), false, "other environment");
  const other = { ...app, bundleIdentifier: "invalid.example" };
  assert.equal(accepts(other), false, "other app");
});
