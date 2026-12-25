import { z } from "zod";

// Any other reply does not judge the token, so parsing throws a server error.
const verdict = z.union([
  // Cloudflare's published test keys accept anyone and return no cdata.
  z.object({
    success: z.literal(true),
    metadata: z.object({ result_with_testing_key: z.literal(true) }),
  }),
  z.object({ success: z.literal(true), cdata: z.string() }),
  z.object({
    success: z.literal(false),
    "error-codes": z
      .array(z.enum(["invalid-input-response", "timeout-or-duplicate"]))
      .min(1),
  }),
]);

export function turnstileVerifier(secret: string) {
  return async (response: string, cdata: string) => {
    const reply = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret, response }),
        // Answer before the browser gives up on a stalled check.
        signal: AbortSignal.timeout(10_000),
      },
    );
    const result = verdict.parse(await reply.json());
    if (!result.success) return null;
    if ("metadata" in result) return "development";
    return result.cdata === cdata ? "production" : null;
  };
}
