import { createHash } from "node:crypto";
import { z } from "zod";

export function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export const maxSlots = 128;
const identifier = z
  .string()
  .max(48)
  .regex(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u);
const value = z.union([z.boolean(), z.int().min(0).max(65_535), identifier]);
export const slot = z.strictObject({
  key: identifier,
  event: identifier,
  properties: z
    .record(identifier, value)
    .refine((record) => Object.keys(record).length <= 6),
});
export const planVersion = z.int().min(1).max(65_535);
const schema = z.strictObject({
  app: identifier,
  clientName: z.string().regex(/^[A-Z][A-Za-z0-9]{0,47}$/u),
  planVersion,
  participationKey: identifier,
  slots: z.array(slot).min(1).max(maxSlots),
});

function normalize({ key, event, properties }: z.output<typeof slot>) {
  return {
    key,
    event,
    properties: Object.fromEntries(
      Object.entries(properties).toSorted(([left], [right]) =>
        left < right ? -1 : 1,
      ),
    ),
  };
}
function validateVariants(slots: z.output<typeof slot>[]) {
  const variants = new Set<string>();
  const shapes = new Map<string, string>();
  for (const { event, properties } of slots) {
    const identity = JSON.stringify([event, properties]);
    const shape = JSON.stringify(
      Object.entries(properties).map(([name, item]) => [name, typeof item]),
    );
    if (
      variants.has(identity) ||
      (shapes.has(event) && shapes.get(event) !== shape)
    ) {
      throw new Error(`Duplicate or inconsistent variant for ${event}`);
    }
    shapes.set(event, shape);
    variants.add(identity);
  }
}

export function parsePlan(input: unknown) {
  const { clientName, ...source } = schema.parse(input);
  const keys = new Set(source.slots.map((item) => item.key));
  if (keys.size !== source.slots.length || !keys.has(source.participationKey)) {
    throw new Error(`Invalid slot keys for ${source.app}`);
  }
  // The digest depends on this key order.
  const plan = {
    app: source.app,
    planVersion: source.planVersion,
    participationKey: source.participationKey,
    slots: source.slots.map(normalize),
  };
  validateVariants(plan.slots);
  return { ...plan, clientName, planDigest: hash(JSON.stringify(plan)) };
}
export type Plan = ReturnType<typeof parsePlan>;
