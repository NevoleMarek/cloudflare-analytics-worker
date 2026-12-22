import { and, sql } from "drizzle-orm";
import type { Context } from "hono";
import { z } from "zod";
import type { Database } from "./db.js";
import { scope } from "./event-repository.js";
import { planVersion } from "./plan.js";
import type { Registry } from "./plan-registry.js";
import { filters } from "./schema.js";
import { planTotals } from "./table.js";

const query = filters.extend({
  planVersion: z
    .string()
    .regex(/^[1-9]\d{0,4}$/u)
    .transform(Number)
    .pipe(planVersion)
    .optional(),
});
const ratios = z.union([
  query.extend({ metric: z.string() }),
  query.extend({ numerator: z.string(), denominator: z.string() }),
]);

function selectRatio(registry: Registry, input: z.output<typeof ratios>) {
  if ("metric" in input) {
    return registry.named.get(input.metric);
  }
  const { numerator, denominator } = input;
  const plans = registry.plans.filter(
    ({ slots }) =>
      slots.some((item) => item.key === numerator) &&
      slots.some((item) => item.key === denominator),
  );
  if (numerator === denominator || plans.length === 0) {
    return null;
  }
  return {
    numerator,
    denominator,
    planVersions: plans.map((plan) => plan.planVersion),
    appVersions: undefined,
    environments: undefined,
  };
}
// One D1 binding even when old releases and their plans remain eligible.
function inList(
  column:
    | typeof planTotals.planVersion
    | typeof planTotals.appVersion
    | typeof planTotals.environment,
  values: number[] | string[],
) {
  return sql`${column} in (select value from json_each(${JSON.stringify(values)}))`;
}
type Cohort = Omit<typeof planTotals.$inferSelect, "key" | "count">;
async function counts(
  { db, registry }: Source,
  selection: z.output<typeof query>,
  versions: number[],
) {
  const entries = await db
    .select()
    .from(planTotals)
    .where(
      and(
        scope(planTotals, registry.app, selection),
        inList(planTotals.planVersion, versions),
      ),
    )
    .orderBy(
      planTotals.participationWeek,
      planTotals.appVersion,
      planTotals.planVersion,
    );
  const groups = new Map<string, Cohort & { counts: Record<string, number> }>();
  for (const { key, count, ...cohort } of entries) {
    const id = JSON.stringify(cohort);
    const group = groups.get(id) ?? {
      ...cohort,
      counts: emptyCounts(registry, cohort.planVersion),
    };
    group.counts[key] = count;
    groups.set(id, group);
  }
  return [...groups.values()];
}
function emptyCounts(
  registry: Registry,
  version: number,
): Record<string, number> {
  const plan = registry.plans.find((item) => item.planVersion === version);
  if (!plan) {
    throw new Error("Missing registered plan");
  }
  return Object.fromEntries(plan.slots.map((item) => [item.key, 0]));
}
interface Source {
  db: Database;
  registry: Registry;
}
const metricQuery = ratios.transform((input) => ({
  kind: "metrics" as const,
  input,
}));
const countQuery = query.transform((input) => ({
  kind: "counts" as const,
  input,
}));
export async function planReport(c: Context, source: Source, metrics: boolean) {
  const params = new URL(c.req.url).searchParams;
  const parsed = (metrics ? metricQuery : countQuery).safeParse(
    Object.fromEntries(params),
  );
  if (!parsed.success || params.size !== new Set(params.keys()).size) {
    return c.body(null, 400);
  }

  const versions = source.registry.plans
    .map((plan) => plan.planVersion)
    .filter(
      (version) =>
        parsed.data.input.planVersion === undefined ||
        version === parsed.data.input.planVersion,
    );
  if (versions.length === 0) {
    return c.body(null, 400);
  }
  if (parsed.data.kind === "counts") {
    return c.json({ rows: await counts(source, parsed.data.input, versions) });
  }
  return metricsReport(c, source, { input: parsed.data.input, versions });
}
async function metricsReport(
  c: Context,
  source: Source,
  { input, versions }: { input: z.output<typeof ratios>; versions: number[] },
) {
  const choice = selectRatio(source.registry, input);
  if (!choice) {
    return c.body(null, 400);
  }
  const { numerator, denominator, planVersions } = choice;
  const eligiblePlanVersions = versions.filter((version) =>
    planVersions.includes(version),
  );
  const rows = await metricRows(source, input, {
    choice,
    eligiblePlanVersions,
  });
  return c.json({
    kind: "approximate_count_ratio",
    numerator,
    denominator,
    eligiblePlanVersions,
    rows,
  });
}

const dimensions = {
  app: planTotals.app,
  environment: planTotals.environment,
  participationWeek: planTotals.participationWeek,
  platform: planTotals.platform,
  appVersion: planTotals.appVersion,
  planVersion: planTotals.planVersion,
};
function total(key: string) {
  return sql<number>`sum(case when ${planTotals.key} = ${key} then ${planTotals.count} else 0 end)`;
}
async function metricRows(
  { db, registry }: Source,
  input: z.output<typeof ratios>,
  {
    choice,
    eligiblePlanVersions,
  }: {
    choice: NonNullable<ReturnType<typeof selectRatio>>;
    eligiblePlanVersions: number[];
  },
) {
  const { numerator, denominator, appVersions, environments } = choice;
  const rows = await db
    .select({
      ...dimensions,
      numeratorCount: total(numerator),
      denominatorCount: total(denominator),
    })
    .from(planTotals)
    .where(
      and(
        scope(planTotals, registry.app, input),
        inList(planTotals.planVersion, eligiblePlanVersions),
        appVersions ? inList(planTotals.appVersion, appVersions) : undefined,
        environments ? inList(planTotals.environment, environments) : undefined,
      ),
    )
    .groupBy(...Object.values(dimensions))
    .orderBy(
      planTotals.participationWeek,
      planTotals.appVersion,
      planTotals.planVersion,
    );
  return rows.map((row) =>
    Object.assign(row, {
      ratio:
        row.denominatorCount === 0
          ? null
          : row.numeratorCount / row.denominatorCount,
    }),
  );
}
