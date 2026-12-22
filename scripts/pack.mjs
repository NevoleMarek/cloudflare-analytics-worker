import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import root from "../package.json" with { type: "json" };

const { name, version, license, type, engines, dependencies } = root;
const modules = [
  "scripts/sdk/render",
  "scripts/sdk/swift",
  "src/apple",
  "src/db",
  "src/enrollment",
  "src/event-repository",
  "src/events",
  "src/plan",
  "src/plan-api",
  "src/plan-registry",
  "src/plan-report",
  "src/plan-routes",
  "src/plan-schema",
  "src/request-event",
  "src/schema",
  "src/server",
  "src/table",
];
export const files = [
  "README.md",
  "LICENSE",
  "THIRD_PARTY_NOTICES.txt",
  ...modules.flatMap((name) => [name + ".js", name + ".d.ts"]),
];

export function pack() {
  const bun = execFileSync("bun", ["--version"], { encoding: "utf8" }).trim();
  if (root.packageManager !== "bun@" + bun)
    throw Error("Use " + root.packageManager + " to build the archive");
  const output = resolve(".local/release");
  mkdirSync(output, { recursive: true });
  using directory = mkdtempDisposableSync(".local/package-");
  const stage = directory.path;

  execFileSync("tsc", ["-p", "tsconfig.release.json", "--outDir", stage], {
    stdio: "inherit",
  });

  const entry = (path) => ({ types: path + ".d.ts", import: path + ".js" });
  const manifest = {
    name,
    version,
    license,
    description: root.description,
    repository: root.repository,
    type,
    engines,
    dependencies,
    exports: {
      "./server": entry("./src/server"),
      "./render": entry("./scripts/sdk/render"),
    },
    files,
  };
  writeFileSync(
    stage + "/package.json",
    JSON.stringify(manifest, null, 2) + "\n",
  );
  for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.txt"])
    copyFileSync(file, stage + "/" + file);
  copyFileSync("scripts/package-README.md", stage + "/README.md");

  const filename = name + "-" + version + ".tgz";
  const archive = resolve(output, filename);
  execFileSync(
    "bun",
    ["pm", "pack", "--ignore-scripts", "--filename", archive],
    {
      cwd: stage,
    },
  );
  const sha = createHash("sha256").update(readFileSync(archive)).digest("hex");
  writeFileSync(archive + ".sha256", sha + "  " + filename + "\n");
  console.log(".local/release/" + filename + "  SHA-256 " + sha);
}

if (import.meta.main) pack();
