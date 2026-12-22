import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import {
  existsSync,
  symlinkSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import plan from "../examples/plan.json";
import { demoPlan } from "../examples/events";
import { render } from "../scripts/sdk/render";
import { registerPlans } from "../src/plan-registry";

test("Both clients use the newest plan and match the registered digest regardless of discovery order", () => {
  const latest = { ...plan, planVersion: 2, slots: [plan.slots[0]] };
  const { plans } = registerPlans([plan, latest], []);
  assert.equal(plans[0].planDigest, demoPlan.planDigest);
  const generated = render([latest, plan]);
  assert.deepEqual(generated, render([plan, latest]));
  for (const source of Object.values(generated)) {
    assert.ok(source.includes(plans[1].planDigest));
    assert.ok(!source.includes("saved_note"));
  }
});

test("The generator rejects duplicate versions, missing participation and Swift case collisions", () => {
  assert.throws(() => render([plan, plan]), /Duplicate version/);
  assert.throws(
    () => render([{ ...plan, participationKey: "absent" }]),
    /Invalid slot keys/,
  );
  assert.throws(
    () =>
      render([
        {
          ...plan,
          slots: [
            { key: "opened", event: "level1", properties: {} },
            { key: "other", event: "level_1", properties: {} },
          ],
        },
      ]),
    /Swift identifier collision/,
  );
});

test("A deployment cannot redefine a slot key across versions", () => {
  const changed = {
    ...plan,
    planVersion: 2,
    slots: [{ key: "opened", event: "changed", properties: {} }],
  };
  assert.throws(() => registerPlans([plan, changed], []), /Redefined slot/);
});

test("CLI check identifies stale consumer output without rewriting it", () => {
  mkdirSync(".local", { recursive: true });
  const path = mkdtempSync(".local/check-") + "/events.ts";
  writeFileSync(path, "stale");
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "scripts/sdk/generate.ts",
      "--check",
      "--typescript",
      path,
      "examples/plan.json",
    ],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /events.ts is outdated/);
  assert.equal(readFileSync(path, "utf8"), "stale");
});

test("CLI rejects filesystem aliases before replacing any plan or output", () => {
  mkdirSync(".local", { recursive: true });
  const dir = mkdtempSync(".local/alias-");
  const input = join(dir, "plan.json");
  const swift = join(dir, "Events.swift");
  const alias = join(dir, "alias");
  const original = JSON.stringify(plan);
  writeFileSync(input, original);
  writeFileSync(swift, "previous");
  symlinkSync("plan.json", alias);
  const hard = join(dir, "linked");
  linkSync(swift, hard);
  symlinkSync(".", join(dir, "mirror"), "dir");
  const fresh = join(dir, "new");
  const outputs = [
    [swift, alias],
    [swift, hard],
    [fresh, join(dir, "mirror", "new")],
  ];
  if (existsSync(join(dir, "PLAN.JSON")))
    outputs.push([swift, join(dir, "PLAN.JSON")]);
  for (const [first, output] of outputs) {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "scripts/sdk/generate.ts",
        "--swift",
        first,
        "--typescript",
        output,
        input,
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 1, output);
    assert.match(result.stderr, /distinct plan and output paths/);
    assert.equal(readFileSync(input, "utf8"), original);
    assert.equal(readFileSync(swift, "utf8"), "previous");
    assert.equal(existsSync(fresh), false);
  }
});
