import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempDisposableSync,
  realpathSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import root from "../package.json" with { type: "json" };
import { files, pack } from "./pack.mjs";

assert.equal(root.private, true);
const filename = root.name + "-" + root.version + ".tgz";
const archive = resolve(".local/release", filename);
function build() {
  pack();
  const hash = createHash("sha256").update(readFileSync(archive)).digest("hex");
  assert.equal(
    readFileSync(archive + ".sha256", "utf8"),
    hash + "  " + filename + "\n",
  );
  return hash;
}
assert.equal(build(), build(), "Repeated builds must produce the same archive");

const expected = ["package.json", ...files];
const tar = (...args) => execFileSync("tar", args, { encoding: "utf8" });
assert.deepEqual(
  tar("-tzf", archive).trim().split("\n").sort(),
  expected.map((f) => "package/" + f).sort(),
);
for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.txt"]) {
  assert.equal(
    tar("-xOzf", archive, "package/" + file),
    readFileSync(file, "utf8"),
  );
}
const manifest = JSON.parse(tar("-xOzf", archive, "package/package.json"));
assert.deepEqual(Object.keys(manifest.exports).sort(), [
  "./render",
  "./server",
]);
assert.deepEqual(manifest.dependencies, root.dependencies);
assert.equal(manifest.name, root.name);
assert.equal(manifest.license, "MIT");
assert.ok(manifest.description && manifest.description === root.description);
assert.deepEqual(manifest.repository, {
  type: "git",
  url: "git+https://github.com/NevoleMarek/cloudflare-analytics-worker.git",
});
assert.equal(manifest.version, root.version);
assert.equal(manifest.scripts, undefined);
assert.equal(manifest.cloudflare, undefined);
const contents = tar("-xOzf", archive);
assert.ok(!contents.includes(process.cwd()));
assert.doesNotMatch(
  contents,
  /\/Users\/|\/home\/|file:\/\/|sourceMappingURL|SIGNING_KEY|REPORT_TOKEN|APPLE_TEAM_ID|APPLE_BUNDLE_ID|saved_note/,
);

using directory = mkdtempDisposableSync(resolve(tmpdir(), "worker-consumer-"));
const cwd = realpathSync(directory.path);
assert.ok(
  !cwd.startsWith(process.cwd() + "/"),
  "Use a temporary directory outside the checkout",
);
const home = join(cwd, "home");
mkdirSync(home);
const env = {
  HOME: home,
  PATH: process.env.PATH,
  TMPDIR: cwd,
  CI: "true",
  WRANGLER_SEND_METRICS: "false",
};
const run = (cmd, ...args) =>
  execFileSync(cmd, args, { cwd, env, stdio: "inherit" });
copyFileSync(archive, join(cwd, "library.tgz"));
writeFileSync(
  join(cwd, "package.json"),
  JSON.stringify({
    private: true,
    type: "module",
    dependencies: { [root.name]: "file:./library.tgz" },
  }),
);
run(
  "bun",
  "install",
  "--ignore-scripts",
  "--registry=https://registry.npmjs.org",
);

// Check the consumer's independently resolved packages before loading any code.
function packages(path) {
  return Bun.JSONC.parse(readFileSync(path, "utf8")).packages;
}
const known = new Set(
  Object.values(packages("bun.lock")).map(
    ([id, , , integrity]) => id + " " + integrity,
  ),
);
const installed = packages(join(cwd, "bun.lock"));
assert.equal(installed[root.name]?.[0], root.name + "@./library.tgz");
for (const [name, [id, , , integrity]] of Object.entries(installed)) {
  const path = join(cwd, "node_modules", name, "package.json");
  assert.equal(realpathSync(path), path);
  const pkg = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(pkg.name, name);
  for (const dependency of Object.keys(pkg.dependencies ?? {})) {
    assert.ok(installed[dependency], name + " requires local " + dependency);
  }
  if (name === root.name) {
    assert.deepEqual(pkg, manifest);
    continue;
  }
  assert.equal(id, name + "@" + pkg.version);
  assert.ok(
    integrity && known.has(id + " " + integrity),
    "Review dependency " + id,
  );
}
copyFileSync("scripts/release-consumer.ts", join(cwd, "consumer.ts"));
run(
  "tsc",
  "--ignoreConfig",
  "--noEmit",
  "--strict",
  "--skipLibCheck",
  "--module",
  "nodenext",
  "--target",
  "es2024",
  "consumer.ts",
);
run("node", "consumer.ts");
// Import the Worker without starting Bun’s automatic HTTP server.
run("bun", "--no-install", "-e", 'await import("./consumer.ts")');
writeFileSync(
  join(cwd, "wrangler.json"),
  JSON.stringify({
    name: "consumer",
    main: "consumer.ts",
    compatibility_date: "2026-12-01",
    compatibility_flags: ["nodejs_compat"],
    d1_databases: [
      {
        binding: "DB",
        database_name: "demo",
        database_id: "00000000-0000-0000-0000-000000000000",
      },
    ],
  }),
);
run("wrangler", "deploy", "--dry-run", "--outdir", "dist");
