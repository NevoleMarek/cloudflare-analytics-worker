import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { receipts } from "./table.js";

export function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
export function matchesBatch(
  table: typeof receipts,
  key: Pick<typeof receipts.$inferSelect, "app" | "environment" | "batchHash">,
) {
  return and(
    eq(table.app, key.app),
    eq(table.environment, key.environment),
    eq(table.batchHash, key.batchHash),
  );
}
