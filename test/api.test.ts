import assert from "node:assert/strict";
import test from "node:test";
import { local } from "./local";

test("Retries count once, conflicting grants cannot replace a receipt, and isolated reports show one save per two opens", async () => {
  await using demo = await local(8920);
  const { grants } = await demo.issue();
  const { grant } = grants[0];
  const responses = await Promise.all([
    demo.post("submit", { grant }),
    demo.post("submit", { grant }),
  ]);
  assert.deepEqual(
    responses.map((r) => r.status),
    [204, 204],
  );
  assert.equal((await demo.post("submit", { grant }, "other")).status, 401);
  const conflicting = await demo.issue({ ...demo.input, appVersion: "2.0.0" });
  assert.equal(
    (await demo.post("submit", { grant: conflicting.grants[0].grant })).status,
    409,
  );
  assert.deepEqual(await (await demo.report("events/v2", "other")).json(), {
    rows: [],
  });
  assert.equal(
    (await demo.report("events/v2", "demo", demo.secret)).status,
    401,
  );
  const counts = (await (await demo.report()).json()) as {
    rows: { counts: unknown }[];
  };
  assert.deepEqual(
    counts.rows.map((row) => row.counts),
    [{ opened: 1, saved_note: 0 }],
  );
  assert.equal(
    (await demo.post("submit", { grant: grants[1].grant })).status,
    204,
  );
  const second = await demo.issue({
    ...demo.input,
    eventIds: demo.input.eventIds.map(() => crypto.randomUUID()),
  });
  assert.equal(
    (await demo.post("submit", { grant: second.grants[0].grant })).status,
    204,
  );
  const metrics = (await (
    await demo.report("metrics?numerator=saved_note&denominator=opened")
  ).json()) as { rows: { ratio: number }[] };
  assert.equal(metrics.rows[0].ratio, 0.5);
  console.log(
    JSON.stringify(
      { report: await (await demo.report()).json(), metrics },
      null,
      2,
    ),
  );
});

test("Report filters return only the matching weekly totals", async () => {
  await using demo = await local(8920);
  const { grants } = await demo.issue();
  await demo.post("submit", { grant: grants[0].grant });
  for (const [filter, rows] of [
    ["participationWeek=2099-W01", 1],
    ["participationWeek=2099-W02", 0],
    ["appVersion=1.0.0&platform=ios&planVersion=1", 1],
    ["appVersion=2.0.0", 0],
    ["environment=development", 0],
  ] as const) {
    const report = (await (
      await demo.report("events/v2?" + filter)
    ).json()) as { rows: unknown[] };
    assert.equal(report.rows.length, rows, filter);
  }
});
