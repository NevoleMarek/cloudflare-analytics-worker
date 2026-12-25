import type {
  D1Database,
  RateLimit,
  ScheduledController,
} from "@cloudflare/workers-types";
import { Hono } from "hono";
import { z } from "zod";
import { appleVerifier } from "./apple";
import { registry } from "./plans";
import { handleError, planRoutes } from "./plan-routes";
import { dayMs } from "./schema";

const credential = z.string().regex(/^[a-f0-9]{64}$/u);
const origin = z
  .string()
  .refine((x) => /^https?:[^*]+$/u.test(x) && URL.parse(x)?.origin === x);
const configuration = z
  .object({
    APPLE_TEAM_ID: z.string().regex(/^(?:[A-Z0-9]{10})?$/u),
    APPLE_BUNDLE_ID: z
      .string()
      .max(255)
      .regex(/^(?:[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+)?$/u),
    SIGNING_KEY: credential,
    REPORT_TOKEN: credential,
    WEB_ORIGINS: z
      .string()
      .default("")
      .transform((list) => (list ? list.split(/ *, */u) : []))
      .pipe(z.array(origin)),
    WEB_LIMITER: z.custom<RateLimit>().optional(),
  })
  .refine((value) => value.SIGNING_KEY !== value.REPORT_TOKEN)
  .refine((value) => !value.WEB_ORIGINS.length || value.WEB_LIMITER)
  // Only a web-only Worker may leave the Apple settings blank, and then both.
  .refine((value) =>
    value.APPLE_TEAM_ID
      ? value.APPLE_BUNDLE_ID
      : !value.APPLE_BUNDLE_ID && value.WEB_ORIGINS.length,
  );
type Bindings = { DB: D1Database } & Partial<z.input<typeof configuration>>;

export default {
  fetch(request: Request, env: Bindings) {
    const { data } = configuration.safeParse(env);
    if (!env.DB || !data) return new Response("Unconfigured", { status: 503 });
    const verifier = data.APPLE_TEAM_ID
      ? appleVerifier({
          teamIdentifier: data.APPLE_TEAM_ID,
          bundleIdentifier: data.APPLE_BUNDLE_ID,
        })
      : undefined;
    const web = data.WEB_ORIGINS.length
      ? { origins: data.WEB_ORIGINS, limiter: data.WEB_LIMITER! }
      : undefined;
    const api = new Hono();
    api.onError(handleError);
    planRoutes(api, env.DB, {
      apps: [{ registry, verifier, web }],
      clock: Date.now,
      token: data.REPORT_TOKEN,
      secret: data.SIGNING_KEY,
    });
    return api.fetch(request);
  },
  async scheduled(controller: ScheduledController, env: Bindings) {
    await env.DB.prepare("DELETE FROM receipts WHERE expiresDay <= ?")
      .bind(Math.floor(controller.scheduledTime / dayMs))
      .run();
  },
};
