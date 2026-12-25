import { Buffer } from "node:buffer";
import type { D1Database } from "@cloudflare/workers-types";
import type { Context, Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { challenge, enroll, submit } from "./plan-api";
import type { Authenticator, Registry } from "./plan-registry";
import { countReport, ratioReport } from "./plan-report";

const actions = [
  ["challenge", 8192, challenge],
  ["enroll", 32_768, enroll],
  ["submit", 4096, submit],
] as const;

export function planRoutes(
  api: Hono,
  db: D1Database,
  {
    apps,
    clock,
    token,
    secret,
  }: {
    apps: ReadonlyArray<{ registry: Registry; verifier: Authenticator }>;
    clock: () => number;
    token: string;
    secret: string;
  },
) {
  if (!/^[a-f0-9]{64}$/u.test(secret)) throw new Error("Invalid secret");
  const key = Buffer.from(secret, "hex");
  for (const { registry, verifier } of apps) {
    const prefix = `/v1/apps/${registry.app}`;
    api.use(`${prefix}/*`, async (c, next) => {
      await next();
      c.header("Cache-Control", "no-store");
    });
    api.use(`${prefix}/report/*`, bearerAuth({ token }));
    api.get(`${prefix}/report/events/v2`, (c) =>
      countReport(c, { db, registry }),
    );
    api.get(`${prefix}/report/metrics`, (c) =>
      ratioReport(c, { db, registry }),
    );
    for (const [name, maxSize, handle] of actions) {
      api.post(
        `${prefix}/native/events/v2/${name}`,
        bodyLimit({ maxSize }),
        async (c) => {
          const type = c.req.header("content-type") ?? "";
          if (!/^application\/json(?:\s*;|$)/iu.test(type)) {
            return c.body(null, 415);
          }
          const input = await c.req.json().catch((error) => {
            if (error instanceof SyntaxError) return undefined;
            throw error;
          });
          return handle(c, input, {
            db,
            registry,
            verifier,
            key,
            now: clock(),
          });
        },
      );
    }
  }
}

export function handleError(error: Error, c: Context) {
  if (error instanceof HTTPException) {
    return error.getResponse();
  }
  // Log only error types. Messages can contain request data.
  const name = (value: unknown) =>
    value instanceof Error ? value.constructor.name : undefined;
  console.error(
    JSON.stringify({ error: name(error), cause: name(error.cause) }),
  );
  return c.json({ detail: "Internal Server Error" }, 500);
}
