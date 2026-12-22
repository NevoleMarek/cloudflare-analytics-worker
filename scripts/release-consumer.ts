import {
  createDb,
  parsePlan,
  registerPlans,
  type Plan,
} from "cloudflare-analytics-worker/server";
import { render } from "cloudflare-analytics-worker/render";

const source = {
  app: "library",
  clientName: "Library",
  planVersion: 1,
  participationKey: "joined",
  slots: [{ event: "joined", key: "joined", properties: {} }],
};
const digest =
  "9f088645535417312e4bd2804671735ff0335e028c5553206ad1ac327d441f08";
const plan: Plan = parsePlan(source);
const { swift, typescript } = render([source]);
if (
  plan.planDigest !== digest ||
  !swift.includes(digest) ||
  !typescript.includes(digest)
) {
  throw Error("Client definitions must match the server plan");
}

export default {
  fetch(_request: Request, env: { DB: Parameters<typeof createDb>[0] }) {
    createDb(env.DB);
    return Response.json({ app: registerPlans([source], []).app });
  },
};
