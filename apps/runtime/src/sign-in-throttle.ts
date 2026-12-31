/**
 * How often a sign-in may fail.
 *
 * Counted per client, so a person who mistypes a code is slowed down and nobody else is. There is deliberately no
 * limit for the node as a whole: one stranger with many addresses would reach it and keep the owner out, and a code has
 * 80 bits, so guessing from many addresses gets nowhere without one. What the node bounds instead is how many refusals
 * get a line of their own in the audit trail. It is held in memory: a restart forgets it, which costs an attacker a
 * restart they cannot cause and saves the owner from a lockout that outlives the reason for it.
 */
const WINDOW_MS = 60_000;
const PER_CLIENT = 5;
const RECORDED_PER_NODE = 120;
/** Clients remembered at once. Past it the oldest is forgotten. */
const MAX_CLIENTS = 2_000;

export class AttemptThrottle {
  readonly #byClient = new Map<string, number[]>();
  #recorded: number[] = [];
  readonly #perClient: number;

  /** `perClient` is how many failures a window allows before the client waits. */
  constructor(perClient = PER_CLIENT) {
    this.#perClient = perClient;
  }

  /** Seconds this client has to wait before trying again; zero when it may try now. */
  waitSeconds(client: string, nowMs: number): number {
    const since = nowMs - WINDOW_MS;
    const mine = (this.#byClient.get(client) ?? []).filter((at) => at > since);
    const oldest = mine[mine.length - this.#perClient];
    return oldest === undefined ? 0 : Math.max(1, Math.ceil((oldest + WINDOW_MS - nowMs) / 1000));
  }

  /** Count a failure. Answers whether it is still one of those worth a line of its own in the audit trail. */
  failed(client: string, nowMs: number): boolean {
    const since = nowMs - WINDOW_MS;
    const mine = (this.#byClient.get(client) ?? []).filter((at) => at > since);
    mine.push(nowMs);
    this.#byClient.delete(client);
    this.#byClient.set(client, mine);
    if (this.#byClient.size > MAX_CLIENTS) {
      const oldest = this.#byClient.keys().next().value;
      if (oldest !== undefined) this.#byClient.delete(oldest);
    }
    this.#recorded = this.#recorded.filter((at) => at > since);
    if (this.#recorded.length >= RECORDED_PER_NODE) return false;
    this.#recorded.push(nowMs);
    return true;
  }

  succeeded(client: string): void {
    this.#byClient.delete(client);
  }
}
