import type { Context } from "hono";
import { SignJWT } from "jose";
import type { z } from "zod";

import type { Database } from "./db.js";

import { collectEvent } from "./event-repository.js";
import { hash } from "./enrollment.js";
import { verify } from "./events.js";
import {
  challengeClaims,
  commitments,
  context,
  enrollment,
  grantClaims,
  submission,
} from "./plan-schema.js";
import type { Authenticator, Registry } from "./plan-registry.js";
import { eligible, grantExpiry } from "./schema.js";

interface Session {
  db: Database;
  registry: Registry;
  verifier: Authenticator;
  key: Uint8Array;
  now: number;
}
function selected(session: Session, body: z.output<typeof context>) {
  return eligible(body.participationWeek, session.now)
    ? session.registry.plans.find(
        (plan) =>
          plan.planVersion === body.planVersion &&
          plan.planDigest === body.planDigest,
      )
    : undefined;
}
async function challenge(c: Context, input: unknown, session: Session) {
  const parsed = commitments.safeParse(input);
  if (
    !parsed.success ||
    selected(session, parsed.data)?.slots.length !== parsed.data.eventIds.length
  ) {
    return c.body(null, 400);
  }
  const { eventIds: ids, ...body } = parsed.data;
  const issued = Math.floor(session.now / 1000);
  const value = await new SignJWT({
    ...body,
    app: session.registry.app,
    idsDigest: hash(ids.join("\n")),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience("event-enroll-v2")
    .setIssuedAt(issued)
    .setExpirationTime(issued + 300)
    .setJti(crypto.randomUUID())
    .sign(session.key);
  return c.json({ challenge: value });
}
async function enroll(c: Context, input: unknown, session: Session) {
  const parsed = enrollment.safeParse(input);
  if (!parsed.success) {
    return c.body(null, 400);
  }
  const { eventIds: ids, ...proof } = parsed.data;
  const claims = challengeClaims.safeParse(
    await verify(proof.challenge, session, "event-enroll-v2"),
  );
  if (
    !claims.success ||
    claims.data.app !== session.registry.app ||
    claims.data.idsDigest !== hash(ids.join("\n"))
  ) {
    return c.body(null, 401);
  }
  return authorize(c, session, { proof, ids, claims: claims.data });
}
async function authorize(
  c: Context,
  session: Session,
  {
    proof,
    ids,
    claims,
  }: {
    proof: Omit<z.output<typeof enrollment>, "eventIds">;
    ids: string[];
    claims: z.output<typeof challengeClaims>;
  },
) {
  const plan = selected(session, claims);
  if (
    !plan ||
    plan.slots.length !== ids.length ||
    session.verifier.enroll(proof, claims.environment, session.now) === null
  ) {
    return c.body(null, 401);
  }
  return issue(c, session.key, { body: context.parse(claims), plan, ids });
}
async function issue(
  c: Context,
  key: Uint8Array,
  {
    body,
    plan,
    ids,
  }: {
    body: z.output<typeof context>;
    plan: Registry["plans"][number];
    ids: string[];
  },
) {
  const expiresAt = grantExpiry(body.participationWeek);
  const grants = await Promise.all(
    plan.slots.map(async (item, index) => {
      const grant = await new SignJWT({
        ...body,
        app: plan.app,
        ...item,
        eventId: ids[index],
      })
        .setProtectedHeader({ alg: "HS256" })
        .setAudience("event-submit-v2")
        .setExpirationTime(expiresAt)
        .sign(key);
      return { key: item.key, grant };
    }),
  );
  return c.json({ grants, expiresAt });
}
async function submit(c: Context, input: unknown, session: Session) {
  const parsed = submission.safeParse(input);
  if (!parsed.success) {
    return c.body(null, 400);
  }
  const claims = grantClaims.safeParse(
    await verify(parsed.data.grant, session, "event-submit-v2"),
  );
  if (
    !claims.success ||
    claims.data.app !== session.registry.app ||
    claims.data.exp !== grantExpiry(claims.data.participationWeek)
  ) {
    return c.body(null, 401);
  }
  return spend(c, claims.data, session);
}
async function spend(
  c: Context,
  body: z.output<typeof grantClaims>,
  session: Session,
) {
  const item = selected(session, body)?.slots.find(
    (entry) => entry.key === body.key,
  );
  if (
    !item ||
    item.event !== body.event ||
    JSON.stringify(item.properties) !== JSON.stringify(body.properties)
  ) {
    return c.body(null, 401);
  }
  return c.body(null, await collectEvent(session.db, body));
}
export { challenge, enroll, submit };
