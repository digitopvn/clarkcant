import { desktopBridge } from "./desktop-compact.ts";
import type { MessageKey } from "./i18n/messages.ts";

/**
 * Clark on another computer, opened by the desktop app in a window of its own.
 *
 * This page names an address and is told a list. The window, its sign-in and what it may reach belong to the app's main
 * process (`apps/desktop/src/other-homes.mjs`), whose answers are read here as untrusted, like any the shell gives.
 */

export interface OtherHome {
  origin: string;
  open: boolean;
}

export type OtherHomesAnswer = { ok: true; homes: OtherHome[] } | { ok: false; why: OtherHomeRefusal };

const REFUSALS = ["address", "encryption", "certificate", "unreachable", "notClark"] as const;
export type OtherHomeRefusal = (typeof REFUSALS)[number] | "failed";

export interface OtherHomesBridge {
  list: () => Promise<OtherHomesAnswer>;
  open: (address: string, locale: "en" | "vi") => Promise<OtherHomesAnswer>;
  forget: (origin: string) => Promise<OtherHomesAnswer>;
}

function readAnswer(answer: unknown): OtherHomesAnswer {
  const { ok, homes, refused } = (typeof answer === "object" && answer !== null ? answer : {}) as { ok?: unknown; homes?: unknown; refused?: unknown };
  if (ok !== true || !Array.isArray(homes)) return { ok: false, why: REFUSALS.find((known) => known === refused) ?? "failed" };
  return {
    ok: true,
    homes: homes.flatMap((home: unknown) => {
      const { origin, open } = (typeof home === "object" && home !== null ? home : {}) as { origin?: unknown; open?: unknown };
      return typeof origin === "string" ? [{ origin, open: open === true }] : [];
    }),
  };
}

/** What the desktop app offers, or nothing in a browser and in an app from before it could. */
export function otherHomesBridge(scope: unknown = globalThis): OtherHomesBridge | undefined {
  const given = (desktopBridge(scope) as { otherHomes?: unknown } | undefined)?.otherHomes;
  if (typeof given !== "object" || given === null) return undefined;
  const methods = given as Record<string, unknown>;
  const ask = async (name: string, input?: unknown): Promise<OtherHomesAnswer> => {
    const method = methods[name];
    if (typeof method !== "function") return { ok: false, why: "failed" };
    try {
      return readAnswer(await (method as (input?: unknown) => Promise<unknown>)(input));
    } catch {
      return { ok: false, why: "failed" };
    }
  };
  return {
    list: () => ask("list"),
    open: (address, locale) => ask("open", { address, locale }),
    forget: (origin) => ask("forget", origin),
  };
}

/** An address the way a person says it: without what every one of them starts with. */
export const homeName = (origin: string): string => origin.replace(/^https?:\/\//u, "");

export const refusalKey = (why: OtherHomeRefusal): MessageKey => `homes.refused.${why}`;
