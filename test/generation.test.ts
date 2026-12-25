import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { banner, render } from "cloudflare-analytics-worker/render";
import { parsePlan } from "cloudflare-analytics-worker/server";
import plan from "../examples/plan.json";
import { type DemoEvent, demoPlan } from "../examples/events";

// Type-checked by `bun run build`.
({ event: "saved", properties: { kind: "note" } }) satisfies DemoEvent;

test("Both clients use the newest plan and match the registered digest regardless of discovery order", () => {
  const latest = { ...plan, planVersion: 2, slots: [plan.slots[0]] };
  assert.equal(parsePlan(plan).planDigest, demoPlan.planDigest);
  const generated = render([latest, plan]);
  assert.deepEqual(generated, render([plan, latest]));
  for (const source of Object.values(generated)) {
    assert.ok(source.includes(parsePlan(latest).planDigest));
    assert.ok(!source.includes("saved_note"));
  }
});

test("Swift cases escape reserved words and name booleans and numbers", () => {
  const slots = [
    { key: "repeated", event: "repeat", properties: {} },
    { key: "mode_default", event: "mode", properties: { kind: "default" } },
    { key: "sync_on", event: "sync", properties: { enabled: true } },
    { key: "level_1", event: "level", properties: { value: 1 } },
    { key: "level_21", event: "level", properties: { value: 21 } },
  ];
  const { swift } = render([{ ...plan, participationKey: "repeated", slots }]);
  assert.match(swift, /^ +case `repeat`$/mu);
  assert.match(swift, /^ +case `default` = "mode_default"$/mu);
  assert.match(swift, /^ +case `true` = "sync_on"$/mu);
  // Swift names cannot start with a digit.
  assert.match(swift, /^ +case [a-z]\w* = "level_1"$/mu);
  assert.match(swift, /^ +case [a-z]\w* = "level_21"$/mu);
});

test("The generator rejects invalid plan sets and Swift name collisions", () => {
  const withSlots = (...slots: object[]) => [
    { ...plan, slots: [plan.slots[0], ...slots] },
  ];
  const redefined = {
    ...plan,
    planVersion: 2,
    slots: [{ key: "opened", event: "changed", properties: {} }],
  };
  const cases: [unknown[], RegExp][] = [
    [[], /Expected distinct plan versions/],
    [[plan, plan], /Expected distinct plan versions/],
    [[plan, { ...plan, app: "other", planVersion: 2 }], /one app/],
    [[plan, redefined], /Redefined slot/],
    [[{ ...plan, participationKey: "absent" }], /Invalid slot keys/],
    [[{ ...plan, clientName: "Analytics" }], /Reserved clientName/],
    [
      withSlots(
        { key: "one", event: "level1", properties: {} },
        { key: "other", event: "level_1", properties: {} },
      ),
      /Swift identifier collision/,
    ],
    [
      withSlots(
        { key: "one", event: "view", properties: { name: "level1" } },
        { key: "other", event: "view", properties: { name: "level_1" } },
      ),
      /Swift identifier collision/,
    ],
  ];
  for (const [plans, message] of cases) {
    assert.throws(() => render(plans), message);
  }
});

test("The CLI replaces generated files but never a plan, and check changes nothing", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "events-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const input = join(dir, "plan.json");
  const link = join(dir, "link.ts");
  const swift = join(dir, "new", "Events.swift");
  const typescript = join(dir, "events.ts");
  const original = JSON.stringify(plan);
  writeFileSync(input, original);
  symlinkSync("plan.json", link);
  const generate = (output: string, ...flags: string[]) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "scripts/sdk/generate.ts",
        "--swift",
        swift,
        "--typescript",
        output,
        input,
        ...flags,
      ],
      { encoding: "utf8" },
    );

  assert.match(generate(swift).stderr, /output paths must differ/);
  assert.match(generate(link).stderr, /link.ts is not a generated file/);
  assert.equal(readFileSync(input, "utf8"), original);
  assert.equal(existsSync(swift), false);

  const stale = `${banner}\nstale`;
  writeFileSync(typescript, stale);
  const result = generate(typescript);
  assert.equal(result.status, 0, result.stderr);
  const expected = render([plan]);
  assert.equal(readFileSync(swift, "utf8"), expected.swift);
  assert.equal(readFileSync(typescript, "utf8"), expected.typescript);

  writeFileSync(typescript, stale);
  const check = generate(typescript, "--check");
  assert.equal(check.status, 1);
  assert.match(check.stderr, /events.ts is outdated/);
  assert.equal(readFileSync(typescript, "utf8"), stale);
});
