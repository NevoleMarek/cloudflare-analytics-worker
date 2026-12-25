interface Plan {
  readonly app: string;
  readonly planVersion: number;
  readonly planDigest: string;
  readonly participationKey: string;
  readonly slots: readonly { readonly key: string }[];
}
// Fixed at opt-in, even if the site ships a newer plan later.
interface OptIn {
  cohort: {
    participationWeek: string;
    planVersion: number;
    planDigest: string;
  };
  // One random ID for each event of the plan, participation first.
  eventIds: [key: string, id: string][];
}

// The UTC ISO week, which belongs to the year of its Thursday.
function currentWeek() {
  const day = new Date();
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7));
  const year = day.getUTCFullYear();
  const week = 1 + Math.floor((+day - Date.UTC(year, 0, 1)) / 604_800_000);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

export class AnalyticsClient<const P extends Plan> {
  readonly #plan: P;
  readonly #endpoint: string;
  readonly #optInKey: string;
  #waiting = false;

  /** Sends events left from earlier visits. Does nothing without a stored opt-in. */
  constructor(plan: P, options: { url: string }) {
    this.#plan = plan;
    this.#endpoint = new URL(
      `/v1/apps/${plan.app}/web/events/v2`,
      options.url,
    ).href;
    this.#optInKey = `analytics:${plan.app}`;
    // After an opt-out in another tab, erase any late write from this one.
    globalThis.window?.addEventListener("storage", () => {
      if (!this.enabled) this.disable();
    });
    this.#deliver();
  }

  get enabled() {
    return this.#optIn() !== null;
  }

  /** Call only on an explicit opt-in. Throws if the browser cannot save the choice. */
  enable() {
    if (this.enabled) return;
    this.disable();
    const { planVersion, planDigest, participationKey, slots } = this.#plan;
    const keys = new Set([participationKey, ...slots.map(({ key }) => key)]);
    const optIn: OptIn = {
      cohort: { participationWeek: currentWeek(), planVersion, planDigest },
      eventIds: [...keys].map((key) => [key, crypto.randomUUID()]),
    };
    localStorage.setItem(this.#optInKey, JSON.stringify(optIn));
    this.#deliver();
  }

  /** Erases everything stored, or throws. Requests already started cannot be recalled. */
  disable() {
    // The choice goes last, so other tabs hear of it once the events are gone.
    for (const item of Object.keys(localStorage)) {
      if (item.startsWith(`${this.#optInKey}:`)) localStorage.removeItem(item);
    }
    localStorage.removeItem(this.#optInKey);
  }

  /** Counts an event once. Does nothing without a stored opt-in and never throws. */
  record(key: P["slots"][number]["key"]) {
    if (!this.enabled) return;
    const item = `${this.#optInKey}:${key}`;
    try {
      if (!localStorage.getItem(item)) localStorage.setItem(item, "waiting");
    } catch (error) {
      console.debug("Analytics event not saved:", error);
    }
    this.#deliver();
  }

  // Null when off, unreadable, blocked or on a server.
  #optIn() {
    try {
      const optIn: OptIn = JSON.parse(localStorage.getItem(this.#optInKey)!);
      return optIn.eventIds[0] ? optIn : null;
    } catch {
      return null;
    }
  }

  // One tab sends at a time. After a failure, the next event or visit tries again.
  #deliver() {
    if (this.#waiting || !this.enabled) return;
    this.#waiting = true;
    navigator.locks
      ?.request(this.#optInKey, () => {
        this.#waiting = false;
        return this.#send();
      })
      .catch((error) => console.debug("Analytics will retry later:", error));
  }

  async #send() {
    const optIn = this.#optIn();
    if (!optIn) return;
    const [participation, optInId] = optIn.eventIds[0]!;
    for (const [key, eventId] of optIn.eventIds) {
      const item = `${this.#optInKey}:${key}`;
      const state = localStorage.getItem(item);
      // Opting in records participation.
      if (state === "sent" || (!state && key !== participation)) continue;
      const { status } = await fetch(this.#endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...optIn.cohort, key, eventId }),
        credentials: "omit",
        referrerPolicy: "no-referrer",
        keepalive: true,
        signal: AbortSignal.timeout(30_000),
      });
      // After an opt-out, or a new opt-in with new IDs, this answer is obsolete.
      if (this.#optIn()?.eventIds[0]![1] !== optInId) return;
      if (status === 429) return;
      // Counted, or never countable. Anything else may not come from the Worker.
      if (status === 204 || status === 422) localStorage.setItem(item, "sent");
    }
  }
}
