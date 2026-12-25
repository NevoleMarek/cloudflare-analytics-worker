import assert from "node:assert/strict";
import test from "node:test";
import { local, startWorker } from "./local";

test("Retries count once, conflicting grants cannot replace a receipt, and isolated reports show one save per two opens", async (t) => {
  const { db } = await startWorker(t);
  const demo = local(db);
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

test("Reports separate weeks, app versions and plan versions, and filters keep only matching rows", async (t) => {
  const { db } = await startWorker(t);
  const demo = local(db);
  demo.clock.now = Date.UTC(2099, 0, 5);
  const [week1, week2] = ["2099-W01", "2099-W02"];
  const [first, second] = demo.registry.plans;
  const record = async (
    cohort: Partial<typeof demo.input>,
    keys: string[],
    plan = first,
  ) => {
    const { grants } = await demo.issue({
      ...demo.input,
      ...cohort,
      planVersion: plan.planVersion,
      planDigest: plan.planDigest,
      eventIds: plan.slots.map(() => crypto.randomUUID()),
    });
    for (const { key, grant } of grants)
      if (keys.includes(key))
        assert.equal((await demo.post("submit", { grant })).status, 204);
  };
  await record({ participationWeek: week1 }, ["opened", "saved_note"]);
  await record({ participationWeek: week1, appVersion: "2.0.0" }, ["opened"]);
  await record({ participationWeek: week2 }, ["saved_note"]);
  await record({ participationWeek: week2 }, ["opened"], second);
  await record({ environment: "development" }, ["opened"]);

  const a = [week1, "1.0.0", 1, { opened: 1, saved_note: 1 }];
  const b = [week1, "2.0.0", 1, { opened: 1, saved_note: 0 }];
  const c = [week2, "1.0.0", 1, { opened: 0, saved_note: 1 }];
  // Plan version 2 has no saved_note slot.
  const d = [week2, "1.0.0", 2, { opened: 1 }];
  const development = [week1, "1.0.0", 1, { opened: 1, saved_note: 0 }];
  for (const [filter, expected] of [
    ["", [a, b, c, d]],
    ["participationWeek=2099-W01", [a, b]],
    ["participationWeek=2099-W03", []],
    ["platform=ios&appVersion=1.0.0", [a, c, d]],
    ["appVersion=2.0.0", [b]],
    ["planVersion=1", [a, b, c]],
    ["planVersion=2", [d]],
    ["environment=development", [development]],
  ] as const) {
    const { rows } = (await (
      await demo.report("events/v2?" + filter)
    ).json()) as { rows: Record<string, unknown>[] };
    assert.deepEqual(
      rows.map((row) => [
        row.participationWeek,
        row.appVersion,
        row.planVersion,
        row.counts,
      ]),
      expected,
      filter,
    );
  }
  const ratios = (await (
    await demo.report("metrics?numerator=saved_note&denominator=opened")
  ).json()) as {
    eligiblePlanVersions: number[];
    rows: { planVersion: number; ratio: number | null }[];
  };
  assert.deepEqual(ratios.eligiblePlanVersions, [1]);
  assert.deepEqual(
    ratios.rows.map((row) => [row.planVersion, row.ratio]),
    [
      [1, 1],
      [1, 0],
      [1, null],
    ],
  );
  for (const filter of [
    "appversion=2.0.0",
    "appVersion=1.0.0&appVersion=2.0.0",
  ])
    assert.equal(
      (await demo.report("events/v2?" + filter)).status,
      400,
      filter,
    );
});
