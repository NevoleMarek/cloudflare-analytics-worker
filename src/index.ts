import type {
  D1Database,
  ScheduledController,
} from "@cloudflare/workers-types";
import { Hono } from "hono";
import { z } from "zod";
import { appleVerifier } from "./apple";
import { createDb } from "./db";
import { registry } from "./plans";
import { planRoutes } from "./plan-routes";
import { handleError } from "./request-event";
import { dayMs } from "./schema";

const credential = z.string().regex(/^[a-f0-9]{64}$/u);
const configuration = z
  .object({
    APPLE_TEAM_ID: z.string().regex(/^[A-Z0-9]{10}$/u),
    APPLE_BUNDLE_ID: z
      .string()
      .max(255)
      .regex(/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/u),
    SIGNING_KEY: credential,
    REPORT_TOKEN: credential,
  })
  .refine((value) => value.SIGNING_KEY !== value.REPORT_TOKEN);
type Bindings = { DB: D1Database } & Partial<z.input<typeof configuration>>;

export default {
  fetch(request: Request, env: Bindings) {
    const config = configuration.safeParse(env);
    if (!env.DB || !config.success)
      return new Response("Unconfigured", { status: 503 });
    const { APPLE_TEAM_ID, APPLE_BUNDLE_ID, SIGNING_KEY, REPORT_TOKEN } =
      config.data;
    const verifier = appleVerifier({
      teamIdentifier: APPLE_TEAM_ID,
      bundleIdentifier: APPLE_BUNDLE_ID,
    });
    const api = new Hono();
    api.onError(handleError);
    planRoutes(api, createDb(env.DB), {
      apps: [{ registry, verifier }],
      clock: Date.now,
      token: REPORT_TOKEN,
      secret: SIGNING_KEY,
    });
    return api.fetch(request);
  },
  async scheduled(controller: ScheduledController, env: Bindings) {
    await env.DB.prepare("DELETE FROM receipts WHERE expiresDay <= ?")
      .bind(Math.floor(controller.scheduledTime / dayMs))
      .run();
  },
};
