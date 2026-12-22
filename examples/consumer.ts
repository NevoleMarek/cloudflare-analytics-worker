import { demoPlan, type DemoEvent } from "./events";
export const saved: DemoEvent = { event: "saved", properties: { kind: "note" } };
export const app = demoPlan.app;
