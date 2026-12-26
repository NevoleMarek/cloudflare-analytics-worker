import { z } from "zod";
import { maxSlots, planVersion, slot } from "./plan";
import { cohort } from "./schema";

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const eventId = z.uuidv4().toLowerCase();
const eventIds = z
  .array(eventId)
  .min(1)
  .max(maxSlots)
  .refine((ids) => new Set(ids).size === ids.length);
export const context = z.object({ ...cohort, planVersion, planDigest: digest });
export const commitments = z.strictObject({
  ...context.shape,
  platform: z.literal("ios"),
  eventIds,
});
export const challengeClaims = z.strictObject({
  ...context.shape,
  app: z.string(),
  aud: z.literal("event-enroll-v2"),
  exp: z.int(),
  iat: z.int(),
  jti: z.uuidv4(),
  idsDigest: digest,
});
// Receipts store a digest of these claims in this order, so it must not change.
export const grantClaims = z.strictObject({
  ...context.shape,
  ...slot.shape,
  eventId,
  app: z.string(),
  aud: z.literal("event-submit-v2"),
  exp: z.int(),
});
const token = z.string().min(1).max(2048);
export const enrollment = z.strictObject({
  challenge: token,
  keyId: z.base64().length(44),
  attestation: z.base64().min(4).max(24_576),
  eventIds,
});
export const webSubmission = z.strictObject({
  participationWeek: cohort.participationWeek,
  planVersion,
  planDigest: digest,
  key: z.string(),
  eventId,
});
export const submission = z.strictObject({ grant: token });
