import { Buffer } from "node:buffer";
import type { D1Database } from "@cloudflare/workers-types";
import type { Context, Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { challenge, enroll, enrollWeb, submit } from "./plan-api";
import type { Authenticator, Registry, WebVerifier } from "./plan-registry";
import { countReport, ratioReport } from "./plan-report";

const actions = [
  ["native", "challenge", 8192, challenge],
  ["native", "enroll", 32_768, enroll],
  ["native", "submit", 4096, submit],
  ["web", "enroll", 8192, enrollWeb],
  ["web", "submit", 4096, submit],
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
    apps: ReadonlyArray<{
      registry: Registry;
      verifier?: Authenticator;
      webVerifier?: WebVerifier;
    }>;
    clock: () => number;
    token: string;
    secret: string;
  },
) {
  if (!/^[a-f0-9]{64}$/u.test(secret)) throw new Error("Invalid secret");
  const key = Buffer.from(secret, "hex");
  for (const { registry, verifier, webVerifier } of apps) {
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
    // Requests carry no cookies, and Turnstile limits which sites can enroll.
    if (webVerifier) api.use(`${prefix}/web/*`, cors({ maxAge: 86_400 }));
    for (const [client, name, maxSize, handle] of actions) {
      if (!(client === "web" ? webVerifier : verifier)) continue;
      api.post(
        `${prefix}/${client}/events/v2/${name}`,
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
            webVerifier,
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
