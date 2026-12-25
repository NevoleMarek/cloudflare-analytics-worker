import type { D1Database } from "@cloudflare/workers-types";
import type { Context } from "hono";
import { z } from "zod";
import { type Plan, planVersion } from "./plan";
import type { Registry } from "./plan-registry";
import { cohort } from "./schema";

const query = z
  .strictObject(cohort)
  .partial()
  .extend({
    environment: cohort.environment.default("production"),
    // Web counts are weaker evidence, so a report never mixes them with iOS.
    platform: cohort.platform.default("ios"),
    planVersion: z.coerce.number().pipe(planVersion).optional(),
  });
const ratioQuery = query
  .extend({ numerator: z.string(), denominator: z.string() })
  .refine((input) => input.numerator !== input.denominator);

interface Source {
  db: D1Database;
  registry: Registry;
}
function parse<T extends z.ZodType>(c: Context, schema: T) {
  const params = new URL(c.req.url).searchParams;
  return params.size === new Set(params.keys()).size
    ? schema.safeParse(Object.fromEntries(params)).data
    : undefined;
}
function selected(plans: Plan[], version?: number) {
  return plans.filter(
    (plan) => version === undefined || plan.planVersion === version,
  );
}
async function countRows(
  { db, registry }: Source,
  input: z.output<typeof query>,
  plans: Plan[],
) {
  const { results } = await db
    .prepare(
      `SELECT app, environment, participationWeek, platform, appVersion, planVersion,
        json_group_object(key, count) AS counts
      FROM planTotals
      WHERE app = ?1 AND environment = ?2
        AND planVersion IN (SELECT value FROM json_each(?3))
        AND (?4 IS NULL OR participationWeek = ?4)
        AND platform = ?5
        AND (?6 IS NULL OR appVersion = ?6)
      GROUP BY participationWeek, appVersion, planVersion, platform
      ORDER BY participationWeek, appVersion, planVersion, platform`,
    )
    .bind(
      registry.app,
      input.environment,
      JSON.stringify(plans.map((plan) => plan.planVersion)),
      input.participationWeek ?? null,
      input.platform,
      input.appVersion ?? null,
    )
    .all<{ planVersion: number; counts: string }>();
  const zeros = Object.fromEntries(
    plans.map((plan) => [
      plan.planVersion,
      Object.fromEntries(plan.slots.map((item) => [item.key, 0])),
    ]),
  );
  return results.map((row) => {
    const recorded: Record<string, number> = JSON.parse(row.counts);
    return { ...row, counts: { ...zeros[row.planVersion], ...recorded } };
  });
}

export async function countReport(c: Context, source: Source) {
  const input = parse(c, query);
  if (!input) return c.body(null, 400);
  const plans = selected(source.registry.plans, input.planVersion);
  if (!plans.length) return c.body(null, 400);
  return c.json({ rows: await countRows(source, input, plans) });
}

export async function ratioReport(c: Context, source: Source) {
  const input = parse(c, ratioQuery);
  if (!input) return c.body(null, 400);
  const { numerator, denominator } = input;
  const plans = selected(source.registry.plans, input.planVersion).filter(
    ({ slots }) =>
      [numerator, denominator].every((key) =>
        slots.some((item) => item.key === key),
      ),
  );
  if (!plans.length) return c.body(null, 400);
  const rows = await countRows(source, input, plans);
  return c.json({
    kind: "approximate_count_ratio",
    numerator,
    denominator,
    eligiblePlanVersions: plans.map((plan) => plan.planVersion),
    rows: rows.map(({ counts, ...cohort }) => ({
      ...cohort,
      numeratorCount: counts[numerator],
      denominatorCount: counts[denominator],
      ratio: counts[denominator]
        ? counts[numerator] / counts[denominator]
        : null,
    })),
  });
}
