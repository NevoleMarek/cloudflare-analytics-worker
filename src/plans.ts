import plan from "../examples/plan.json";
import { registerPlans } from "./plan-registry";

// Register every supported version for this deployment.
export const registry = registerPlans([plan], []);
