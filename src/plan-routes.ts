import { Buffer } from "node:buffer";
import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import type { Database } from "./db.js";
import { bodyLimit, readJson } from "./request-event.js";
import { challenge, enroll, submit } from "./plan-api.js";
import type { Authenticator, Registry } from "./plan-registry.js";
import { planReport } from "./plan-report.js";

export function planRoutes(
  api: Hono,
  db: Database,
  {
    apps,
    clock,
    token,
    secret,
  }: {
    apps: ReadonlyArray<{ registry: Registry; verifier: Authenticator }>;
    clock: () => number;
    token: string | null;
    secret: string | null;
  },
) {
  for (const { registry, verifier } of apps.values()) {
    const prefix = `/v1/apps/${registry.app}`;
    api.route(
      `${prefix}/native/events/v2`,
      planApi(db, secret, { clock, registry, verifier }),
    );
    for (const kind of ["events/v2", "metrics"]) {
      api.get(
        `${prefix}/report/${kind}`,
        async (c, next) => {
          await next();
          c.header("Cache-Control", "no-store");
        },
        token === null
          ? (c) => c.json({ detail: "Unavailable" }, 503)
          : bearerAuth({ token }),
        (c) => planReport(c, { db, registry }, kind === "metrics"),
      );
    }
  }
}
function planApi(
  db: Database,
  secret: string | null,
  options: { registry: Registry; verifier: Authenticator; clock: () => number },
) {
  const api = new Hono();
  const key =
    secret !== null && /^[a-f0-9]{64}$/u.test(secret)
      ? Buffer.from(secret, "hex")
      : null;
  const actions = [
    ["challenge", 8192, challenge],
    ["enroll", 32_768, enroll],
    ["submit", 4096, submit],
  ] as const;
  for (const [name, maxSize, handle] of actions) {
    api.post(
      `/${name}`,
      async (c, next) => {
        c.header("Cache-Control", "no-store");
        await next();
      },
      bodyLimit({ maxSize }),
      async (c) => {
        if (key === null) {
          return c.body(null, 503);
        }
        if (
          !/^application\/json(?:\s*;|$)/iu.test(
            c.req.header("content-type") ?? "",
          )
        ) {
          return c.body(null, 415);
        }
        return handle(c, await readJson(c), {
          ...options,
          key,
          db,
          now: options.clock(),
        });
      },
    );
  }
  return api;
}
