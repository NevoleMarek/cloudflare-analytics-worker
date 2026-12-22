import { type Plan, parsePlan } from "./plan.js";

interface Ratio {
  name: string;
  numerator: string;
  denominator: string;
  planVersions: number[];
  environments?: ("development" | "production")[];
  appVersions?: string[];
}
export function registerPlans(sources: unknown[], metrics: Ratio[]) {
  const plans = sources.map((source) => parsePlan(source));
  const app = plans[0]?.app;
  if (
    app === undefined ||
    plans.some((plan) => plan.app !== app) ||
    new Set(plans.map((plan) => plan.planVersion)).size !== plans.length
  ) {
    throw new Error("Expected distinct plan versions for one app");
  }
  validateKeys(plans);
  const named = new Map(metrics.map((metric) => [metric.name, metric]));
  if (
    named.size !== metrics.length ||
    metrics.some((metric) => !validMetric(plans, metric))
  ) {
    throw new Error(`Invalid metric configuration for ${app}`);
  }
  return { app, plans, named };
}
function validMetric(plans: Plan[], metric: Ratio) {
  const { numerator, denominator, planVersions } = metric;
  return (
    numerator !== denominator &&
    planVersions.length > 0 &&
    planVersions.every((version) => {
      const slots = plans.find((plan) => plan.planVersion === version)?.slots;
      return (
        slots !== undefined &&
        slots.some((item) => item.key === numerator) &&
        slots.some((item) => item.key === denominator)
      );
    })
  );
}

export type Registry = ReturnType<typeof registerPlans>;
function validateKeys(plans: Plan[]) {
  const variants = new Map<string, string>();
  for (const plan of plans) {
    for (const item of plan.slots) {
      const value = JSON.stringify(item);
      if (variants.has(item.key) && variants.get(item.key) !== value) {
        throw new Error(`Redefined slot ${item.key}`);
      }
      variants.set(item.key, value);
    }
  }
}
import type { appleVerifier } from "./apple.js";
export type Authenticator = ReturnType<typeof appleVerifier>;
