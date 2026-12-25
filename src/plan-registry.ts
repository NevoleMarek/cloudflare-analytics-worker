import type { appleVerifier } from "./apple";
import { type Plan, parsePlan } from "./plan";
import type { turnstileVerifier } from "./turnstile";

export function registerPlans(sources: readonly unknown[]) {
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
  return { app, plans };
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
export type Authenticator = ReturnType<typeof appleVerifier>;
export type WebVerifier = ReturnType<typeof turnstileVerifier>;
