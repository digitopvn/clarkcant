/**
 * The subscription limits providers themselves reported, held in memory for `/usage`.
 *
 * Nothing here is computed or estimated: a window exists only because a response header or a stream event of that
 * provider carried it. A restarted node knows nothing until a provider answers again, and says so.
 */
import type { ProviderSignal } from "@clarkcant/pi-adapter";

/** The providers that report 5-hour and weekly subscription windows, and how each one says it. */
export const LIMIT_SOURCES: Readonly<Record<string, string>> = {
  anthropic: "Anthropic rate-limit response headers",
  "openai-codex": "OpenAI Codex rate-limit data",
};

export const FIVE_HOUR_MINUTES = 300;
export const WEEKLY_MINUTES = 10_080;

/** A reading this old is shown with its time and called stale. */
export const LIMIT_STALE_AFTER_MS = 15 * 60_000;

export interface LimitWindow {
  /** The window's length, as the provider stated it (Anthropic names it in the header). */
  minutes?: number;
  usedPercent: number;
  resetsAtMs?: number;
  observedAtMs: number;
}

export interface LimitFailure {
  kind: "auth" | "rate-limited" | "provider-error";
  status: number;
  atMs: number;
  retryAtMs?: number;
}

export interface ProviderLimits {
  windows: LimitWindow[];
  /** The newest failed response, cleared by the next one that succeeds. */
  failure?: LimitFailure;
}

export interface ProviderLimitStore {
  record(signal: ProviderSignal, atMs: number): void;
  /** Drop what was read for an account: it signed in again or out, so the figures may be somebody else's. */
  forget(providerId: string): void;
  read(providerId: string): ProviderLimits | undefined;
  providers(): string[];
}

/** A finite, non-negative number, or nothing: an absent header is never zero. */
function number(value: unknown): number | undefined {
  if (typeof value !== "number" && typeof value !== "string") return undefined;
  if (typeof value === "string" && value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function window(input: { minutes?: number; usedPercent: number; resetsAtSeconds?: number; atMs: number }): LimitWindow {
  return {
    ...(input.minutes === undefined ? {} : { minutes: input.minutes }),
    usedPercent: input.usedPercent,
    ...(input.resetsAtSeconds === undefined || input.resetsAtSeconds === 0 ? {} : { resetsAtMs: input.resetsAtSeconds * 1000 }),
    observedAtMs: input.atMs,
  };
}

function anthropicWindows(headers: Readonly<Record<string, string>>, atMs: number): LimitWindow[] {
  return ([["5h", FIVE_HOUR_MINUTES], ["7d", WEEKLY_MINUTES]] as const).flatMap(([name, minutes]) => {
    // A fraction of the allowance, 1 meaning all of it.
    const used = number(headers[`anthropic-ratelimit-unified-${name}-utilization`]);
    if (used === undefined) return [];
    const resetsAtSeconds = number(headers[`anthropic-ratelimit-unified-${name}-reset`]);
    return [window({ minutes, usedPercent: used * 100, ...(resetsAtSeconds === undefined ? {} : { resetsAtSeconds }), atMs })];
  });
}

/** One Codex window from its parts, which headers and events name the same way. */
function codexWindow(part: (name: "used_percent" | "window_minutes" | "reset_at") => unknown, atMs: number): LimitWindow[] {
  const usedPercent = number(part("used_percent"));
  if (usedPercent === undefined) return [];
  const minutes = number(part("window_minutes"));
  const resetsAtSeconds = number(part("reset_at"));
  // All zeros is how an account with no such window is answered, not a reading of nothing used.
  if (usedPercent === 0 && !minutes && !resetsAtSeconds) return [];
  return [window({ ...(minutes ? { minutes } : {}), usedPercent, ...(resetsAtSeconds === undefined ? {} : { resetsAtSeconds }), atMs })];
}

function windowsOf(signal: ProviderSignal, atMs: number): LimitWindow[] {
  if (signal.providerId === "anthropic") return anthropicWindows(signal.headers ?? {}, atMs);
  if (signal.providerId !== "openai-codex") return [];
  return (["primary", "secondary"] as const).flatMap((slot) => {
    const event = (signal.codexRateLimits as Record<string, Record<string, unknown> | null> | null | undefined)?.[slot];
    return codexWindow(
      (name) => event?.[name] ?? signal.headers?.[`x-codex-${slot}-${name.replaceAll("_", "-")}`],
      atMs,
    );
  });
}

function failureOf(signal: ProviderSignal, atMs: number): LimitFailure | undefined {
  const status = signal.status;
  if (status === undefined || status < 400) return undefined;
  const kind = status === 401 || status === 403 ? "auth" : status === 429 ? "rate-limited" : status >= 500 ? "provider-error" : undefined;
  if (kind === undefined) return undefined;
  const after = number(signal.headers?.["retry-after"]);
  return { kind, status, atMs, ...(after === undefined ? {} : { retryAtMs: atMs + after * 1000 }) };
}

export function createProviderLimitStore(): ProviderLimitStore {
  const held = new Map<string, ProviderLimits>();
  return {
    record(signal, atMs) {
      const before = held.get(signal.providerId) ?? { windows: [] };
      const windows = new Map(before.windows.map((entry) => [entry.minutes, entry]));
      for (const entry of windowsOf(signal, atMs)) windows.set(entry.minutes, entry);
      // A limit event carries no status, but only an answering request sends one, so it ends an earlier failure too.
      const failure = failureOf(signal, atMs);
      held.set(signal.providerId, {
        windows: [...windows.values()].sort((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity)),
        ...(failure === undefined ? {} : { failure }),
      });
    },
    forget: (providerId) => void held.delete(providerId),
    read: (providerId) => held.get(providerId),
    providers: () => [...held.keys()],
  };
}
