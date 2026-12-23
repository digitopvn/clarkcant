/**
 * How often a sign-in may fail.
 *
 * Two windows. One per client, so a person who mistypes a code is slowed down and nobody else is. One for the node, so
 * many clients guessing together are bounded as well. It is held in memory: a restart forgets it, which costs an
 * attacker a restart they cannot cause and saves the owner from a lockout that outlives the reason for it.
 */
const WINDOW_MS = 60_000;
const PER_CLIENT = 5;
const PER_NODE = 120;
/** Clients remembered at once. Past it the oldest is forgotten, and the node-wide window still counts. */
const MAX_CLIENTS = 2_000;

export class AttemptThrottle {
  readonly #byClient = new Map<string, number[]>();
  #all: number[] = [];

  /** Seconds this client has to wait before trying again; zero when it may try now. */
  waitSeconds(client: string, nowMs: number): number {
    const since = nowMs - WINDOW_MS;
    const mine = (this.#byClient.get(client) ?? []).filter((at) => at > since);
    this.#all = this.#all.filter((at) => at > since);
    const waitFor = (times: number[], limit: number): number => {
      const oldest = times[times.length - limit];
      return oldest === undefined ? 0 : Math.max(1, Math.ceil((oldest + WINDOW_MS - nowMs) / 1000));
    };
    return Math.max(waitFor(mine, PER_CLIENT), waitFor(this.#all, PER_NODE));
  }

  failed(client: string, nowMs: number): void {
    const since = nowMs - WINDOW_MS;
    const mine = (this.#byClient.get(client) ?? []).filter((at) => at > since);
    mine.push(nowMs);
    this.#byClient.delete(client);
    this.#byClient.set(client, mine);
    this.#all.push(nowMs);
    if (this.#byClient.size > MAX_CLIENTS) {
      const oldest = this.#byClient.keys().next().value;
      if (oldest !== undefined) this.#byClient.delete(oldest);
    }
  }

  succeeded(client: string): void {
    this.#byClient.delete(client);
  }
}
