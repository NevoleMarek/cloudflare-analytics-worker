import { type Plan, parsePlan } from "../../src/plan.js";
import { renderSwift } from "./swift.js";

const banner = "// Generated from an event plan. Do not edit.";

function latestPlans(inputs: readonly unknown[]) {
  const latest = new Map<string, Plan>();
  const versions = new Set<string>();
  for (const input of inputs) {
    register(parsePlan(input));
  }

  function register(plan: Plan) {
    const version = `${plan.app}@${plan.planVersion}`;
    const previous = latest.get(plan.app);
    if (
      versions.has(version) ||
      (previous && previous.clientName !== plan.clientName)
    ) {
      throw new Error(
        `Duplicate version or inconsistent clientName for ${version}`,
      );
    }
    versions.add(version);
    if (!previous || previous.planVersion < plan.planVersion) {
      latest.set(plan.app, plan);
    }
  }

  return [...latest.values()].toSorted((left, right) =>
    left.app < right.app ? -1 : 1,
  );
}

export function render(inputs: readonly unknown[]) {
  const plans = latestPlans(inputs);
  const clients = new Set(plans.map((plan) => plan.clientName.toLowerCase()));
  if (clients.size !== plans.length || clients.has("analytics")) {
    throw new Error("Duplicate or reserved clientName");
  }

  const swift = [
    banner,
    "import AnalyticsClient",
    ...plans.map((plan) => renderSwift(plan)),
  ].join("\n\n");
  const source = [banner, ...plans.map((plan) => renderTypeScript(plan))].join(
    "\n\n",
  );
  return { swift, typescript: source };
}

function renderTypeScript({ clientName, ...plan }: Plan) {
  const name = clientName.charAt(0).toLowerCase() + clientName.slice(1);
  const variants = plan.slots.map(({ event, properties }) => {
    const fields = Object.entries(properties).map(
      ([field, value]) => `readonly ${field}: ${JSON.stringify(value)}`,
    );
    const data =
      fields.length > 0
        ? `properties: { ${fields.join("; ")} }`
        : "properties?: never";
    return `{ readonly event: "${event}"; readonly ${data} }`;
  });
  return `export const ${name}Plan = ${JSON.stringify(plan)} as const;\n\nexport type ${clientName}Event = ${variants.join(" | ")};`;
}
