// The ChatGPT allowance: a warning at half, and stopping before it runs out.
export const WARN_AT = 50;
export const STOP_AT = 80;
const FRESH_MS = 55000;

const names = { 300: '5-hour', 10080: 'weekly' };
const when = ({ resetsAt }) => (resetsAt ? ` It resets <t:${resetsAt}:R>.` : ''); // Discord shows it as "in 2 hours"
const title = ({ minutes }) => names[minutes] ?? (minutes ? `${Math.round(minutes / 60)}-hour` : 'ChatGPT');

/** From Codex's answer to [{ used: percent, minutes, resetsAt }]. */
export const readLimits = ({ rateLimits: r } = {}) => [r?.primary, r?.secondary].filter(Boolean)
  .map((l) => ({ used: l.usedPercent, minutes: l.windowDurationMins ?? 0, resetsAt: l.resetsAt ?? 0 }));

/** The same limit, and it hasn't reset in between. Reset times can shift by a little. */
export const same = (a, b) => a.minutes === b.minutes && Math.abs(a.resetsAt - b.resetsAt) < Math.max(a.minutes, 60) * 30;

export const over = (limits) => limits.filter((l) => l.used >= STOP_AT);

const describe = (limits) => limits.map((l) => `The ${title(l)} ChatGPT limit is ${l.used}% used.${when(l)}`).join(' ');
export const warning = (limits) => `⚠️ ${describe(limits)} I'll stop by myself at ${STOP_AT}%.`;
export const stopping = (limits) => `🛑 ${describe(limits)} I've stopped so there's some left. Use \`/memes start\` to carry on anyway.`;
export const carryingOn = (limits) => `\nHeads up: ${describe(limits)} I'll keep going, because you started me anyway.`;
export const stayingOut = (limits) => `${describe(limits)} Use \`/memes start\` to start anyway.`;
export const summary = (limits) => (limits?.length
  ? limits.map((l) => `${l.used}% of the ${title(l)} limit${l.resetsAt ? `, resets <t:${l.resetsAt}:R>` : ''}`).join(' · ') : 'not available right now');

export class Quota {
  constructor({ codex, store }) {
    Object.assign(this, { codex, store, last: null, at: 0 });
  }

  /** The limits, up to a minute old, or null if they can't be read. Never throws: memes work without this. */
  async read(now = Date.now()) {
    if (now - this.at < FRESH_MS || this.codex.busy) return this.last; // Codex does one thing at a time
    this.at = now;
    try {
      this.last = readLimits(await this.codex.limits());
      this.failed = false;
    } catch (e) {
      if (!this.failed) console.error(`Could not read the ChatGPT allowance: ${e.message}`);
      this.failed = true;
      this.last = null;
    }
    return this.last;
  }

  /** Limits past half that nobody has been told about. Each comes back once, until it resets. */
  toWarn(limits) {
    const past = limits.filter((l) => l.used >= WARN_AT);
    const fresh = past.filter((l) => !this.store.warned.some((w) => same(w, l)));
    if (fresh.length) this.store.setWarned([...this.store.warned.filter((w) => !fresh.some((l) => l.minutes === w.minutes)), ...fresh]);
    return fresh;
  }

  /** What to tell a call: { stop } or { warn }, each a list of limits, or {}. allowed: limits already over when someone started it. */
  static plan(limits, fresh, allowed = []) {
    const stop = over(limits).filter((l) => !allowed.some((a) => same(a, l)));
    if (stop.length) return { stop };
    const warn = fresh.filter((l) => l.used < STOP_AT);
    return warn.length ? { warn } : {};
  }
}
