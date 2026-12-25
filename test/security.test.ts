import test from "node:test";
import assert from "node:assert/strict";
import type { ScheduledController } from "@cloudflare/workers-types";
import worker from "../src/index";
import { local } from "./local";

test("Enrollment binds app and IDs, grants need their own signature, challenges last one day and grants expire a year after week end", async () => {
  await using demo = await local(8921);
  const { challenge } = (await (
    await demo.post("challenge", demo.input)
  ).json()) as { challenge: string };
  const proof = { ...demo.proof, challenge };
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
  const issued = await demo.issue();
  const [grant, other] = issued.grants.map((item) => item.grant.split("."));
  const forged = [grant[0], grant[1], other[2]].join(".");
  assert.equal((await demo.post("submit", { grant: forged })).status, 401);
  demo.clock.now += 86_400_000 - 1;
  assert.equal((await demo.post("enroll", proof)).status, 200);
  demo.clock.now += 1;
  assert.equal((await demo.post("enroll", proof)).status, 401);
  // ISO week 2099-W01 ends at midnight UTC on January 5.
  const expiry = Date.UTC(2100, 0, 5);
  assert.equal(issued.expiresAt, expiry / 1000);
  demo.clock.now = expiry - 1;
  assert.equal(
    (await demo.post("submit", { grant: issued.grants[0].grant })).status,
    204,
  );
  demo.clock.now = expiry;
  assert.equal(
    (await demo.post("submit", { grant: issued.grants[1].grant })).status,
    401,
  );
  const report = (await (await demo.report()).json()) as {
    rows: { counts: unknown }[];
  };
  assert.deepEqual(report.rows[0].counts, { opened: 1, saved_note: 0 });
});

test("D1 rolls back the receipt when the count cannot be persisted", async () => {
  await using demo = await local(8922);
  const {
    grants: [{ grant }],
  } = await demo.issue();
  await demo.binding.exec(
    "CREATE TRIGGER fail_count BEFORE INSERT ON planTotals BEGIN SELECT RAISE(ABORT,'forced'); END;",
  );
  assert.equal((await demo.post("submit", { grant })).status, 500);
  assert.equal(
    await demo.binding.prepare("SELECT count(*) AS n FROM receipts").first("n"),
    0,
  );
});

test("D1 stores nothing for a grant that its own clock considers expired", async () => {
  await using demo = await local(8922);
  demo.clock.now = Date.UTC(2020, 0, 2);
  const {
    grants: [{ grant }],
  } = await demo.issue({ ...demo.input, participationWeek: "2020-W01" });
  assert.equal((await demo.post("submit", { grant })).status, 401);
  for (const table of ["receipts", "planTotals"])
    assert.equal(
      await demo.binding
        .prepare(`SELECT count(*) AS n FROM ${table}`)
        .first("n"),
      0,
      table,
    );
});

test("Daily cleanup deletes a receipt when its grant expires, not a millisecond earlier", async () => {
  await using demo = await local(8922);
  const {
    grants: [{ grant }],
  } = await demo.issue();
  assert.equal((await demo.post("submit", { grant })).status, 204);
  // A 2099-W01 grant expires at midnight UTC on 2100-01-05.
  const expiry = Date.UTC(2100, 0, 5);
  for (const [scheduledTime, receipts] of [
    [expiry - 1, 1],
    [expiry, 0],
  ]) {
    await worker.scheduled({ scheduledTime } as ScheduledController, {
      DB: demo.binding,
    });
    assert.equal(
      await demo.binding
        .prepare("SELECT count(*) AS n FROM receipts")
        .first("n"),
      receipts,
      new Date(scheduledTime).toISOString(),
    );
  }
});

test("Invalid JSON returns 400, an oversized stream without Content-Length returns 413 and the longest attestation reaches the verifier", async () => {
  await using demo = await local(8921);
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
  const { challenge } = (await (
    await demo.post("challenge", demo.input)
  ).json()) as { challenge: string };
  const attestation = "A".repeat(24_576);
  assert.equal(
    (await demo.post("enroll", { ...demo.proof, challenge, attestation }))
      .status,
    401,
  );
});
