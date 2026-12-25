import test from "node:test";
import assert from "node:assert/strict";
import { local } from "./local";

test("Enrollment binds app and IDs, challenges last five minutes and grants expire a year after week end", async () => {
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
  demo.clock.now += 300000;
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

test("Invalid JSON returns 400 and an oversized stream without Content-Length returns 413", async () => {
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
});
