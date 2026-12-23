import { spawn } from "node:child_process";
import { win32 } from "node:path";

import { terminalEnvironment } from "./child-env.ts";

/**
 * Handing one web address to the browser of the person at this computer.
 *
 * Done by the host and never by a command the model writes: a command runs inside its project and cannot reach the
 * desktop, and it should not have to. The system's own opener is started directly with the address as one argument, so
 * no shell reads it. What comes back says only whether the address was handed over. Nothing here can see the page.
 */

export type HandoffOutcome = { handed: true } | { handed: false; why: "no-browser" | "failed" };

export interface BrowserHandoff {
  /** Whether this computer has a desktop to open anything on. */
  available(): boolean;
  open(address: string): Promise<HandoffOutcome>;
}

/** Whether this process has no screen to put a window on. Only Linux can say: elsewhere a session always has one. */
export function isHeadless(variables: NodeJS.ProcessEnv, platform: string): boolean {
  return platform === "linux" && (variables["DISPLAY"] ?? "") === "" && (variables["WAYLAND_DISPLAY"] ?? "") === "";
}

/** The platform's opener and its arguments, or nothing on a platform this node knows no opener for. */
export function openerFor(
  platform: string,
  address: string,
  variables: NodeJS.ProcessEnv = {},
): { file: string; args: string[] } | undefined {
  switch (platform) {
    case "darwin":
      return { file: "/usr/bin/open", args: [address] };
    case "linux":
      return { file: "xdg-open", args: [address] };
    case "win32":
      // `start` belongs to the command interpreter; this is the same handler without one.
      return {
        file: win32.join(variables["SystemRoot"] ?? "C:\\Windows", "System32", "rundll32.exe"),
        args: ["url.dll,FileProtocolHandler", address],
      };
    default:
      return undefined;
  }
}

/** An opener still running after this long is the browser itself, started in the foreground. */
const HANDED_AFTER_MS = 4_000;

export function createBrowserHandoff(
  input: { platform?: string; variables?: NodeJS.ProcessEnv; spawnImpl?: typeof spawn; handedAfterMs?: number } = {},
): BrowserHandoff {
  const platform = input.platform ?? process.platform;
  const variables = input.variables ?? process.env;
  const available = (): boolean => !isHeadless(variables, platform) && openerFor(platform, "", variables) !== undefined;
  return {
    available,
    open: async (address) => {
      const url = URL.canParse(address) ? new URL(address) : undefined;
      if (url?.protocol !== "https:" || url.username !== "" || url.password !== "") return { handed: false, why: "failed" };
      const opener = available() ? openerFor(platform, url.href, variables) : undefined;
      if (opener === undefined) return { handed: false, why: "no-browser" };
      return await new Promise<HandoffOutcome>((resolve) => {
        // Its own process group and never stopped with the node: what it starts is the person's browser.
        const child = (input.spawnImpl ?? spawn)(opener.file, opener.args, {
          shell: false,
          detached: platform !== "win32",
          windowsHide: true,
          stdio: "ignore",
          env: terminalEnvironment(variables),
        });
        const settle = (outcome: HandoffOutcome): void => {
          clearTimeout(timer);
          resolve(outcome);
        };
        const timer = setTimeout(() => settle({ handed: true }), input.handedAfterMs ?? HANDED_AFTER_MS);
        child.once("error", () => settle({ handed: false, why: "failed" }));
        child.once("exit", (code) => settle(code === 0 ? { handed: true } : { handed: false, why: "failed" }));
        child.unref();
      });
    },
  };
}
