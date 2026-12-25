import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { banner, render } from "./render";

const {
  values: { swift, typescript, check },
  positionals,
} = parseArgs({
  options: {
    swift: { type: "string" },
    typescript: { type: "string" },
    check: { type: "boolean" },
  },
  allowPositionals: true,
});
if (
  !positionals.length ||
  (!swift && !typescript) ||
  swift === typescript
) {
  throw Error(
    "Usage: bun run generate [--check] [--swift Events.swift] [--typescript events.ts] plan.json ... (output paths must differ)",
  );
}
const plans = await Promise.all(
  positionals.map(async (path) => JSON.parse(await readFile(path, "utf8"))),
);
const generated = render(plans);
const outputs: [string, string][] = [];
if (swift) outputs.push([swift, generated.swift]);
if (typescript) outputs.push([typescript, generated.typescript]);

for (const [path, content] of outputs) {
  const current = await readFile(path, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (check && current !== content) throw Error(`${path} is outdated`);
  // Never replace a plan or a handwritten file, even through a link.
  if (current?.startsWith(banner) === false)
    throw Error(`${path} is not a generated file`);
}
if (!check) {
  for (const [path, content] of outputs) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
}
