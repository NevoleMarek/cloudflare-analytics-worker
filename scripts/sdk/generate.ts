import { type FileHandle, mkdir, open, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { format } from "prettier";
import { render } from "./render";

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
if (!positionals.length || (!swift && !typescript)) {
  throw Error(
    "Usage: npm run generate -- [--check] [--swift Events.swift] [--typescript events.ts] plan.json ...",
  );
}
// Reserve missing destinations exclusively, so the filesystem resolves aliases
// (including case folding) before any existing file is truncated.
await using handles = new AsyncDisposableStack();
const identities = new Set<string>();
async function distinct(file: FileHandle) {
  handles.use(file);
  const { dev, ino } = await file.stat({ bigint: true });
  const identity = dev + ":" + ino;
  if (identities.has(identity))
    throw Error("Use distinct plan and output paths");
  identities.add(identity);
  return file;
}
const plans = [];
for (const path of positionals) {
  const file = await distinct(await open(path, "r"));
  plans.push(JSON.parse(await file.readFile("utf8")));
}
const generated = render(plans);
const outputs: [string, string][] = [];
if (swift) outputs.push([swift, generated.swift]);
if (typescript)
  outputs.push([
    typescript,
    await format(generated.typescript, { parser: "typescript" }),
  ]);

const writes = new Map<FileHandle, string>();
const created: string[] = [];
try {
  for (const [path, content] of outputs) {
    if (check) {
      const file = await distinct(await open(path, "r"));
      if ((await file.readFile("utf8")) !== content)
        throw Error(path + " is outdated");
      continue;
    }
    await mkdir(dirname(path), { recursive: true });
    const file = await open(path, "r+").catch(
      async (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        const reserved = await open(path, "wx");
        created.push(path);
        return reserved;
      },
    );
    writes.set(await distinct(file), content);
  }
} catch (error) {
  for (const path of created) await unlink(path);
  throw error;
}
for (const [file, content] of writes) {
  await file.truncate();
  await file.writeFile(content);
}
