import { z } from "zod";
import { maxSlots, planVersion, slot } from "./plan.js";
import { cohort } from "./schema.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const eventId = z.uuidv4().toLowerCase();
const eventIds = z
  .array(eventId)
  .min(1)
  .max(maxSlots)
  .refine((ids) => new Set(ids).size === ids.length);
const context = z.object({ ...cohort, planVersion, planDigest: digest });
const commitments = z.strictObject({ ...context.shape, eventIds });
const challengeClaims = z.strictObject({
  ...context.shape,
  app: z.string(),
  aud: z.literal("event-enroll-v2"),
  exp: z.int(),
  iat: z.int(),
  jti: z.uuidv4(),
  idsDigest: digest,
});
const grantClaims = z.strictObject({
  ...context.shape,
  ...slot.shape,
  eventId,
  app: z.string(),
  aud: z.literal("event-submit-v2"),
  exp: z.int(),
});
const token = z.string().min(1).max(2048);
const enrollment = z.strictObject({
  challenge: token,
  keyId: z.base64().length(44),
  attestation: z.base64().min(4).max(24_576),
  eventIds,
});
const submission = z.strictObject({ grant: token });
export {
  context,
  commitments,
  challengeClaims,
  grantClaims,
  enrollment,
  submission,
};
