import type { Plan } from "../../src/plan";
import { registerPlans } from "../../src/plan-registry";
import { renderSwift } from "./swift";

export const banner = "// Generated from an event plan. Do not edit.";

export function render(inputs: unknown[]) {
  const [plan] = registerPlans(inputs).plans.toSorted(
    (left, right) => right.planVersion - left.planVersion,
  );
  if (plan.clientName.toLowerCase() === "analytics") {
    throw new Error(`Reserved clientName ${plan.clientName}`);
  }
  return {
    swift: [banner, "import AnalyticsClient", renderSwift(plan)].join("\n\n"),
    typescript: [banner, renderTypeScript(plan)].join("\n\n"),
  };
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
    return `\n  | { readonly event: "${event}"; readonly ${data} }`;
  });
  return `export const ${name}Plan = ${JSON.stringify(plan, null, 2)} as const;\n\nexport type ${clientName}Event =${variants.join("")};\n`;
}
