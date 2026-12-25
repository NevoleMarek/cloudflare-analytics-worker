import type { Plan } from "../../src/plan";

type Slot = Plan["slots"][number];

function camel(raw: string) {
  return raw.replaceAll(/_[a-z0-9]/gu, (pair) => pair.slice(1).toUpperCase());
}

function title(raw: string) {
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

const small =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const tens =
  "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");

function label(slot: Slot) {
  const values = Object.values(slot.properties);
  const [value] = values;
  if (values.length !== 1 || value === undefined) {
    return camel(slot.key);
  }
  if (typeof value !== "number") {
    return camel(String(value));
  }
  if (value >= 100) {
    return `value${value}`;
  }
  return (
    small[value] ??
    `${tens[Math.floor(value / 10)]}${value % 10 === 0 ? "" : title(small[value % 10] ?? "")}`
  );
}

function unique(names: string[]) {
  if (new Set(names).size !== names.length) {
    throw new Error(`Swift identifier collision: ${names.join(", ")}`);
  }
}

const keywords = new Set(
  "associatedtype borrowing class consuming deinit enum extension fileprivate func import init inout internal let nonisolated open operator package private precedencegroup protocol public rethrows static struct subscript typealias var break case catch continue default defer do else fallthrough for guard if in repeat return switch where while as any await false is nil self super throw throws true try".split(
    " ",
  ),
);
function escapeName(name: string) {
  return keywords.has(name) ? `\`${name}\`` : name;
}

function group(event: string, slots: Slot[]) {
  const name = camel(event);
  if (!slots[0]) {
    throw new Error(`Missing slots for ${event}`);
  }
  if (Object.keys(slots[0].properties).length === 0) {
    return {
      name,
      declaration: escapeName(name),
      mapping: `case .${escapeName(name)}: "${slots[0].key}"`,
      nested: "",
    };
  }
  const type = `${title(name)}Value`;
  const cases = slots.map((slot) => escapeName(label(slot)));
  unique(cases);
  const values = slots
    .map((slot, index) => `        case ${cases[index]} = "${slot.key}"`)
    .join("\n");
  return {
    name,
    declaration: `${escapeName(name)}(${type})`,
    mapping: `case .${escapeName(name)}(let value): value.rawValue`,
    nested: `    public enum ${type}: String, Sendable {\n${values}\n    }\n\n`,
  };
}

export function renderSwift(plan: Plan) {
  const events = [...new Set(plan.slots.map(({ event }) => event))].map(
    (event) =>
      group(
        event,
        plan.slots.filter((slot) => slot.event === event),
      ),
  );
  unique([
    "appID",
    "planVersion",
    "orderedKeys",
    "planDigest",
    "participationKey",
    "eventKey",
    ...events.map(({ name }) => name),
  ]);
  return `public enum ${plan.clientName}Event: WorkerAnalytics.AnalyticsEvent {
    public static let appID = "${plan.app}"
    public static let planVersion = ${plan.planVersion}
    public static let planDigest = "${plan.planDigest}"
    public static let participationKey = "${plan.participationKey}"
    public static let orderedKeys = [
${plan.slots.map(({ key }) => `        "${key}",`).join("\n")}
    ]

${events.map(({ nested }) => nested).join("")}${events.map(({ declaration }) => `    case ${declaration}`).join("\n")}

    public var eventKey: String {
        switch self {
${events.map(({ mapping }) => `        ${mapping}`).join("\n")}
        }
    }
}
`;
}
