import { and, eq, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import { hash, matchesBatch } from "./enrollment.js";
import { type Filters, dayMs } from "./schema.js";
import { planTotals, receipts } from "./table.js";
export async function collectEvent(db: Database, grant: Spend) {
  const { app, environment, eventId, exp } = grant;
  const identity = {
    app,
    environment,
    batchHash: hash(`event:${eventId}`),
    digest: hash(JSON.stringify(grant)),
  };
  const key = matchesBatch(receipts, identity);
  const attempt = crypto.randomUUID();
  const expiresDay = (exp * 1000) / dayMs;
  // Only the transaction inserting the receipt can select its own attempt.
  const [, stored] = await db.batch([
    db
      .insert(receipts)
      // Do not recreate a purged receipt if verification straddles the midnight sweep.
      .select(
        sql`SELECT ${app}, ${environment}, ${identity.batchHash}, ${identity.digest}, ${attempt}, ${expiresDay}
        WHERE unixepoch() < ${exp}`,
      )
      .onConflictDoNothing(),
    db.select({ digest: receipts.digest }).from(receipts).where(key),
    increment(
      db,
      grant,
      sql`FROM receipts WHERE ${key} AND attempt=${attempt}`,
    ),
  ]);
  if (stored[0] === undefined) {
    return 401;
  }
  return stored[0].digest === identity.digest ? 204 : 409;
}

function increment(db: Database, grant: Spend, source: ReturnType<typeof sql>) {
  const { app, environment, participationWeek, platform, appVersion } = grant;
  const columns = sql`SELECT ${app}, ${environment}, ${participationWeek}, ${platform}, ${appVersion}`;
  return db
    .insert(planTotals)
    .select(sql`${columns}, ${grant.planVersion}, ${grant.key}, 1 ${source}`)
    .onConflictDoUpdate({
      target: [
        planTotals.app,
        planTotals.environment,
        planTotals.participationWeek,
        planTotals.platform,
        planTotals.appVersion,
        planTotals.planVersion,
        planTotals.key,
      ],
      set: { count: sql`${planTotals.count}+1` },
    });
}

export function scope(table: typeof planTotals, app: string, query: Filters) {
  const { environment, participationWeek, platform, appVersion } = query;
  return and(
    eq(table.app, app),
    eq(table.environment, environment),
    participationWeek === undefined
      ? undefined
      : eq(table.participationWeek, participationWeek),
    platform === undefined ? undefined : eq(table.platform, platform),
    appVersion === undefined ? undefined : eq(table.appVersion, appVersion),
  );
}

import type { z } from "zod";
import type { grantClaims } from "./plan-schema.js";
type Spend = z.output<typeof grantClaims>;
