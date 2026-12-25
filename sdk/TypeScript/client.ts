interface Plan {
  readonly app: string;
  readonly planVersion: number;
  readonly planDigest: string;
  readonly participationKey: string;
  readonly slots: readonly { readonly key: string }[];
}
interface State {
  // Every event key recorded so far, participation first.
  recorded: string[];
  // Unused grants, present after enrollment. Each event's grant goes once it is sent.
  grants?: { key: string; grant: string }[];
}
interface Turnstile {
  render(box: HTMLElement, options: object): string | null | undefined;
  remove(widget: string): void;
}

const timeout = 30_000;
const enrollmentWindow = 14 * 86_400_000;

export class AnalyticsClient<const P extends Plan> {
  readonly #plan: P;
  readonly #endpoint: string;
  readonly #sitekey: string;
  readonly #consentKey: string;
  readonly #stateKey: string;
  #waiting = false;
  #stopChallenge?: () => void;

  /** Sends events left from earlier visits. Does nothing without a stored opt-in. */
  constructor(plan: P, options: { url: string; sitekey: string }) {
    this.#plan = plan;
    this.#endpoint = new URL(
      `/v1/apps/${plan.app}/web/events/v2/`,
      options.url,
    ).href;
    this.#sitekey = options.sitekey;
    this.#consentKey = `analytics:${plan.app}`;
    this.#stateKey = `${this.#consentKey}:state`;
    // After an opt-out in another tab, stop here too and erase any late write.
    globalThis.window?.addEventListener("storage", () => {
      if (!this.enabled) this.disable();
    });
    this.#deliver();
  }

  get enabled() {
    return this.#consent() !== null;
  }

  /** Call only on an explicit opt-in. Throws if the browser cannot save the choice. */
  enable() {
    if (!this.enabled) {
      this.disable();
      localStorage.setItem(this.#consentKey, String(Date.now()));
    }
    this.#deliver();
  }

  /** Erases everything stored, or throws. Cannot recall requests already sent. */
  disable() {
    // The choice goes last, so other tabs hear of it once the state is gone.
    localStorage.removeItem(this.#stateKey);
    localStorage.removeItem(this.#consentKey);
    this.#stopChallenge?.();
  }

  /** Counts an event once. Does nothing without a stored opt-in and never throws. */
  record(key: P["slots"][number]["key"]) {
    if (!this.enabled) return;
    try {
      const state = this.#load();
      if (!state.recorded.includes(key)) state.recorded.push(key);
      this.#save(state);
    } catch (error) {
      console.debug("Analytics event not saved:", error);
    }
    this.#deliver();
  }

  // The opt-in time also tells one opt-in from the next. Null when off, blocked or on a server.
  #consent() {
    try {
      return localStorage.getItem(this.#consentKey);
    } catch {
      return null;
    }
  }

  // Missing or damaged state starts over, with participation recorded.
  #load(): State {
    try {
      const state = JSON.parse(localStorage.getItem(this.#stateKey)!);
      if (Array.isArray(state.recorded) && Array.isArray(state.grants ?? []))
        return state;
    } catch {}
    return { recorded: [this.#plan.participationKey] };
  }

  // Another tab writing in the same instant can drop one update.
  #save(state: State) {
    localStorage.setItem(this.#stateKey, JSON.stringify(state));
  }

  // One tab sends at a time. After a failure, the next event or visit tries again.
  #deliver() {
    if (this.#waiting || !this.enabled) return;
    this.#waiting = true;
    navigator.locks
      ?.request(this.#consentKey, () => {
        this.#waiting = false;
        return this.#send();
      })
      .catch((error) => console.debug("Analytics will retry later:", error));
  }

  async #send() {
    // A client created in <head> has no page to run the challenge in yet.
    if (document.readyState === "loading")
      await new Promise((ready) =>
        document.addEventListener("DOMContentLoaded", ready),
      );
    const consent = this.#consent();
    if (consent === null) return;
    if (!this.#load().grants) {
      if (Date.now() - Number(consent) > enrollmentWindow) return;
      const eventIds = this.#plan.slots.map(() => crypto.randomUUID());
      const token = await this.#solveChallenge(eventIds[0]!);
      if (this.#consent() !== consent) return;
      const { planVersion, planDigest } = this.#plan;
      const input = { planVersion, planDigest, eventIds, token };
      const response = await this.#post("enroll", input);
      if (response.status !== 200) return;
      const { grants } = (await response.json()) as Required<State>;
      if (this.#consent() !== consent) return;
      // Another tab's grants can appear late. Replacing used ones would count twice.
      this.#save({ grants, ...this.#load() });
    }
    while (this.#consent() === consent) {
      const { recorded, grants = [] } = this.#load();
      const next = recorded
        .map((key) => grants.find((item) => item.key === key))
        .find((item) => item);
      if (!next) return;
      const { status } = await this.#post("submit", { grant: next.grant });
      if (![204, 401, 409].includes(status)) return;
      if (this.#consent() !== consent) return;
      const unused = grants.filter((item) => item !== next);
      this.#save({ ...this.#load(), grants: unused });
    }
  }

  #post(action: string, body: object) {
    return fetch(this.#endpoint + action, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "omit",
      referrerPolicy: "no-referrer",
      keepalive: true,
      signal: AbortSignal.timeout(timeout),
    });
  }

  // Loads Cloudflare's script, so call it only after opt-in.
  async #solveChallenge(cData: string) {
    const page = globalThis as { turnstile?: Turnstile };
    const box = document.createElement("div");
    // Out of the page's layout, so it cannot move anything.
    box.style.position = "fixed";
    let widget: string | null | undefined;
    try {
      return await new Promise<string>((resolve, reject) => {
        this.#stopChallenge = () => reject("opted out");
        AbortSignal.timeout(timeout).onabort = () =>
          reject("Turnstile did not answer");
        const render = () => {
          // The script can finish loading after the challenge was stopped.
          if (!box.isConnected) return;
          widget = page.turnstile!.render(box, {
            sitekey: this.#sitekey,
            cData,
            retry: "never",
            callback: resolve,
            "error-callback": reject,
          });
        };
        document.body.appendChild(box);
        if (page.turnstile) return render();
        const script = document.createElement("script");
        script.src =
          "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.onerror = reject;
        script.onload = () => Promise.resolve().then(render).catch(reject);
        box.appendChild(script);
      });
    } finally {
      if (widget) page.turnstile?.remove(widget);
      box.remove();
    }
  }
}
