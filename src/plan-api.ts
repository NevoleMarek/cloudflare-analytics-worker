import type { D1Database } from "@cloudflare/workers-types";
import type { Context } from "hono";
import { type JWTPayload, SignJWT, jwtVerify } from "jose";
import type { z } from "zod";
import { collectEvent } from "./event-repository";
import { type Plan, hash } from "./plan";
import {
  challengeClaims,
  commitments,
  context,
  enrollment,
  grantClaims,
  submission,
  webEnrollment,
} from "./plan-schema";
import type { Authenticator, Registry, WebVerifier } from "./plan-registry";
import { dayMs, eligible, grantExpiry, weekOf } from "./schema";

interface Session {
  db: D1Database;
  registry: Registry;
  verifier: Authenticator;
  webVerifier?: WebVerifier;
  key: Uint8Array;
  now: number;
}
type Cohort = z.output<typeof context>;
function selected(
  session: Session,
  body: Pick<Cohort, "participationWeek" | "planVersion" | "planDigest">,
) {
  return eligible(body.participationWeek, session.now)
    ? session.registry.plans.find(
        (plan) =>
          plan.planVersion === body.planVersion &&
          plan.planDigest === body.planDigest,
      )
    : undefined;
}
function sign(claims: JWTPayload, { key }: Session) {
  return new SignJWT(claims).setProtectedHeader({ alg: "HS256" }).sign(key);
}
async function verify(value: string, { key, now }: Session, audience: string) {
  try {
    const { payload } = await jwtVerify(value, key, {
      algorithms: ["HS256"],
      audience,
      currentDate: new Date(now),
    });
    return payload;
  } catch {
    return null;
  }
}
export async function challenge(c: Context, input: unknown, session: Session) {
  const parsed = commitments.safeParse(input);
  if (
    !parsed.success ||
    selected(session, parsed.data)?.slots.length !== parsed.data.eventIds.length
  ) {
    return c.body(null, 400);
  }
  const { eventIds, ...body } = parsed.data;
  const iat = Math.floor(session.now / 1000);
  const value = await sign(
    {
      ...body,
      app: session.registry.app,
      idsDigest: hash(eventIds.join("\n")),
      aud: "event-enroll-v2",
      iat,
      // Stay under 48 hours: Apple's certificate expires that long after attestation.
      exp: iat + dayMs / 1000,
      jti: crypto.randomUUID(),
    },
    session,
  );
  return c.json({ challenge: value });
}
export async function enroll(c: Context, input: unknown, session: Session) {
  const parsed = enrollment.safeParse(input);
  if (!parsed.success) {
    return c.body(null, 400);
  }
  const { eventIds, ...proof } = parsed.data;
  const { data: claims } = challengeClaims.safeParse(
    await verify(proof.challenge, session, "event-enroll-v2"),
  );
  const plan = claims && selected(session, claims);
  if (
    !plan ||
    claims.app !== plan.app ||
    claims.idsDigest !== hash(eventIds.join("\n")) ||
    session.verifier.enroll(proof, claims.environment, session.now) === null
  ) {
    return c.body(null, 401);
  }
  return issue(c, plan, context.parse(claims), eventIds, session);
}
export async function enrollWeb(c: Context, input: unknown, session: Session) {
  const parsed = webEnrollment.safeParse(input);
  if (!parsed.success) {
    return c.body(null, 400);
  }
  const { eventIds, token, ...version } = parsed.data;
  const participationWeek = weekOf(session.now);
  const plan = selected(session, { ...version, participationWeek });
  if (plan?.slots.length !== eventIds.length) {
    return c.body(null, 400);
  }
  const environment = await session.webVerifier?.(token, eventIds[0]);
  if (!environment) {
    return c.body(null, 401);
  }
  const cohort: Cohort = {
    environment,
    platform: "web",
    // A website has no installed version. Plan versions separate its releases.
    appVersion: "0.0.0",
    participationWeek,
    ...version,
  };
  return issue(c, plan, cohort, eventIds, session);
}
async function issue(
  c: Context,
  plan: Plan,
  cohort: Cohort,
  eventIds: string[],
  session: Session,
) {
  const expiresAt = grantExpiry(cohort.participationWeek);
  const grants = await Promise.all(
    plan.slots.map(async (item, index) => ({
      key: item.key,
      grant: await sign(
        {
          // Receipts store a digest of these claims, so their order must not change.
          ...cohort,
          app: plan.app,
          ...item,
          eventId: eventIds[index],
          aud: "event-submit-v2",
          exp: expiresAt,
        },
        session,
      ),
    })),
  );
  return c.json({ grants, expiresAt });
}
export async function submit(c: Context, input: unknown, session: Session) {
  const parsed = submission.safeParse(input);
  if (!parsed.success) {
    return c.body(null, 400);
  }
  const { data: claims } = grantClaims.safeParse(
    await verify(parsed.data.grant, session, "event-submit-v2"),
  );
  if (
    !claims ||
    claims.app !== session.registry.app ||
    claims.exp !== grantExpiry(claims.participationWeek) ||
    // The digest covers every slot, so a signed key implies its event and properties.
    !selected(session, claims)?.slots.some((item) => item.key === claims.key)
  ) {
    return c.body(null, 401);
  }
  return c.body(null, await collectEvent(session.db, claims));
}
