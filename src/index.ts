import type {
  D1Database,
  ScheduledController,
} from "@cloudflare/workers-types";
import { Hono } from "hono";
import { z } from "zod";
import { appleVerifier } from "./apple";
import { registry } from "./plans";
import { handleError, planRoutes } from "./plan-routes";
import { dayMs } from "./schema";
import { turnstileVerifier } from "./turnstile";

const credential = z.string().regex(/^[a-f0-9]{64}$/u);
const configuration = z
  .object({
    APPLE_TEAM_ID: z.string().regex(/^(?:[A-Z0-9]{10})?$/u),
    APPLE_BUNDLE_ID: z
      .string()
      .max(255)
      .regex(/^(?:[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+)?$/u),
    SIGNING_KEY: credential,
    REPORT_TOKEN: credential,
    TURNSTILE_SECRET_KEY: z.string().optional(),
  })
  .refine((value) => value.SIGNING_KEY !== value.REPORT_TOKEN)
  // Only a web-only Worker may leave the Apple settings blank, and then both.
  .refine((value) =>
    value.APPLE_TEAM_ID
      ? value.APPLE_BUNDLE_ID
      : !value.APPLE_BUNDLE_ID && value.TURNSTILE_SECRET_KEY,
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
    const webVerifier = data.TURNSTILE_SECRET_KEY
      ? turnstileVerifier(data.TURNSTILE_SECRET_KEY)
      : undefined;
    const api = new Hono();
    api.onError(handleError);
    planRoutes(api, env.DB, {
      apps: [{ registry, verifier, webVerifier }],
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
