import type { D1Database } from "@cloudflare/workers-types";
import type { z } from "zod";
import { hash } from "./plan";
import type { grantClaims } from "./plan-schema";
import { dayMs } from "./schema";

export async function collectEvent(
  db: D1Database,
  grant: z.output<typeof grantClaims>,
) {
  const identity = [
    grant.app,
    grant.environment,
    hash(`event:${grant.eventId}`),
  ];
  const digest = hash(JSON.stringify(grant));
  const attempt = crypto.randomUUID();
  const [, stored] = await db.batch<{ digest: string }>([
    // Do not recreate a purged receipt if verification straddles the midnight sweep.
    db
      .prepare(
        `INSERT INTO receipts (app, environment, batchHash, digest, attempt, expiresDay)
        SELECT ?, ?, ?, ?, ?, ? WHERE unixepoch() < ?
        ON CONFLICT DO NOTHING`,
      )
      .bind(
        ...identity,
        digest,
        attempt,
        (grant.exp * 1000) / dayMs,
        grant.exp,
      ),
    db
      .prepare(
        "SELECT digest FROM receipts WHERE app = ? AND environment = ? AND batchHash = ?",
      )
      .bind(...identity),
    // Only the transaction inserting the receipt can select its own attempt.
    db
      .prepare(
        `INSERT INTO planTotals (app, environment, participationWeek, platform, appVersion, planVersion, key, count)
        SELECT app, environment, ?, ?, ?, ?, ?, 1 FROM receipts
        WHERE app = ? AND environment = ? AND batchHash = ? AND attempt = ?
        ON CONFLICT DO UPDATE SET count = count + 1`,
      )
      .bind(
        grant.participationWeek,
        grant.platform,
        grant.appVersion,
        grant.planVersion,
        grant.key,
        ...identity,
        attempt,
      ),
  ]);
  const receipt = stored.results[0];
  if (receipt === undefined) return 401;
  return receipt.digest === digest ? 204 : 409;
}
