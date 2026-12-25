import type { D1Database } from "@cloudflare/workers-types";
import type { Context } from "hono";
import { type JWTPayload, SignJWT, jwtVerify } from "jose";
import type { z } from "zod";
import { collectEvent } from "./event-repository";
import { hash } from "./plan";
import {
  challengeClaims,
  commitments,
  context,
  enrollment,
  grantClaims,
  submission,
  webSubmission,
} from "./plan-schema";
import type { Authenticator, Registry } from "./plan-registry";
import { dayMs, eligible, grantExpiry } from "./schema";

interface Session {
  db: D1Database;
  registry: Registry;
  verifier?: Authenticator;
  key: Uint8Array;
  now: number;
}
function selected(
  session: Session,
  body: Omit<z.output<typeof webSubmission>, "key" | "eventId">,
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
    !session.verifier?.enroll(proof, claims.environment, session.now)
  ) {
    return c.body(null, 401);
  }
  const expiresAt = grantExpiry(claims.participationWeek);
  const grants = await Promise.all(
    plan.slots.map(async (item, index) => ({
      key: item.key,
      grant: await sign(
        {
          ...context.parse(claims),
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
export async function submitWeb(c: Context, input: unknown, session: Session) {
  const { data } = webSubmission.safeParse(input);
  if (!data) return c.body(null, 422);
  const { key, eventId, ...version } = data;
  const exp = grantExpiry(version.participationWeek);
  const plan = selected(session, version);
  // The plan may be registered later, or the browser's clock may be ahead.
  if (!plan) return c.body(null, session.now < exp * 1000 ? 404 : 422);
  const item = plan.slots.find((slot) => slot.key === key);
  if (!item) return c.body(null, 422);
  const status = await collectEvent(session.db, {
    environment: c.req.header("Origin")?.startsWith("https:")
      ? "production"
      : "development",
    platform: "web",
    // A website has no installed version. Plan versions separate its releases.
    appVersion: "0.0.0",
    ...version,
    ...item,
    eventId,
    app: plan.app,
    aud: "event-submit-v2",
    exp,
  });
  return c.body(null, status === 204 ? 204 : 422);
}
