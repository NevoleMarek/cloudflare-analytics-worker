import { z } from "zod";

export const dayMs = 86_400_000;
const weekMs = 7 * dayMs;
// Week one contains January 4. Use UTC Mondays, even at year boundaries.
function firstMonday(year: number) {
  const fourth = Date.UTC(year, 0, 4);
  return fourth - ((new Date(fourth).getUTCDay() + 6) % 7) * dayMs;
}

export function startOfWeek(week: string) {
  const year = Number(week.slice(0, 4));
  const start = firstMonday(year) + (Number(week.slice(6)) - 1) * weekMs;
  return start < firstMonday(year + 1) ? start : Number.NaN;
}

const participationWeek = z
  .string()
  .regex(/^20\d{2}-W(?:0[1-9]|[1-4]\d|5[0-3])$/u)
  .refine((week) => Number.isFinite(startOfWeek(week)));
const environment = z.enum(["development", "production"]);
const appVersion = z.string().regex(/^\d{1,5}(?:\.\d{1,5}){2}$/u);
const platform = z.literal("ios");
export const filters = z.strictObject({
  environment: environment.default("production"),
  participationWeek: participationWeek.optional(),
  platform: platform.optional(),
  appVersion: appVersion.optional(),
});
export type Filters = z.output<typeof filters>;
export function grantExpiry(week: string) {
  const end = new Date(startOfWeek(week) + weekMs);
  const month = end.getUTCMonth();
  end.setUTCFullYear(end.getUTCFullYear() + 1);
  if (end.getUTCMonth() !== month) {
    end.setUTCDate(0);
  }
  return end.getTime() / 1000;
}

export function eligible(week: string, now: number) {
  return startOfWeek(week) <= now && now < grantExpiry(week) * 1000;
}

export const cohort = { environment, platform, appVersion, participationWeek };
