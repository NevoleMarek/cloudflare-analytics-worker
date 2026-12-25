import { Buffer } from "node:buffer";
import type { D1Database, RateLimit } from "@cloudflare/workers-types";
import type { Context, Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { challenge, enroll, submit, submitWeb } from "./plan-api";
import type { Authenticator, Registry } from "./plan-registry";
import { countReport, ratioReport } from "./plan-report";

const actions = [
  ["native/events/v2/challenge", 8192, challenge],
  ["native/events/v2/enroll", 32_768, enroll],
  ["native/events/v2/submit", 4096, submit],
  ["web/events/v2", 1024, submitWeb],
] as const;

// One IPv6 visitor usually has a whole /64: four groups, once "::" is expanded.
function network(address: string) {
  const zeros = "0:".repeat(9 - address.split(":").length);
  return address.replace("::", `:${zeros}`).split(":", 4).join(":");
}

export function planRoutes(
  api: Hono,
  db: D1Database,
  {
    apps,
    clock,
    token,
    secret,
  }: {
    apps: ReadonlyArray<{
      registry: Registry;
      verifier?: Authenticator;
      web?: { origins: readonly string[]; limiter: RateLimit };
    }>;
    clock: () => number;
    token: string;
    secret: string;
  },
) {
  if (!/^[a-f0-9]{64}$/u.test(secret)) throw new Error("Invalid secret");
  const key = Buffer.from(secret, "hex");
  for (const { registry, verifier, web } of apps) {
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
    if (web) {
      const { limiter, origins } = web;
      api.use(
        `${prefix}/web/*`,
        cors({ origin: [...origins], maxAge: 86_400 }),
        async (c, next) => {
          if (!origins.includes(c.req.header("Origin") ?? "")) {
            return c.body(null, 403);
          }
          const key = network(c.req.header("CF-Connecting-IP") ?? "unknown");
          const { success } = await limiter.limit({ key });
          return success ? next() : c.body(null, 429);
        },
      );
    }
    for (const [path, maxSize, handle] of actions) {
      if (!(handle === submitWeb ? web : verifier)) continue;
      api.post(`${prefix}/${path}`, bodyLimit({ maxSize }), async (c) => {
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
      });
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
