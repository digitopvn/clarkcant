import { BROWSER_CAPABILITIES, type BrowserCapability, type BrowserCapabilityState } from "@clarkcant/contracts";

/**
 * What this browser offers, asked of the browser itself.
 *
 * Nothing here is told to the node, and nothing here speaks for it: a microphone on this laptop says nothing about the
 * server the page is connected to. Reading a state never prompts; a permission is asked for when the person first uses
 * the thing it guards.
 */

/** The parts of a page's surroundings the answers are read from. Injected, so each browser's case is a unit test. */
export interface BrowserSurroundings {
  isSecureContext: boolean;
  navigator: {
    mediaDevices?: { getUserMedia?: unknown; getDisplayMedia?: unknown; enumerateDevices?: () => Promise<{ kind: string }[]> };
    clipboard?: { writeText?: unknown };
    permissions?: { query: (descriptor: { name: string }) => Promise<{ state: string }> };
  };
  Notification?: { permission: string };
}

/** Clark's page does not use these yet, so saying only that the browser has them would promise something. */
export const NOT_USED_YET: ReadonlySet<BrowserCapability> = new Set(["camera", "screen-capture"]);

export async function browserCapabilities(
  page: BrowserSurroundings = window as unknown as BrowserSurroundings,
): Promise<Record<BrowserCapability, BrowserCapabilityState>> {
  const states = await Promise.all(BROWSER_CAPABILITIES.map(async (capability) => [capability, await stateOf(capability, page)] as const));
  return Object.fromEntries(states) as Record<BrowserCapability, BrowserCapabilityState>;
}

async function stateOf(capability: BrowserCapability, page: BrowserSurroundings): Promise<BrowserCapabilityState> {
  const { navigator } = page;
  switch (capability) {
    case "file-picker":
      // An ordinary file field, which every browser has.
      return "available";
    case "microphone":
      return captureState(page, "microphone", "audioinput");
    case "camera":
      return captureState(page, "camera", "videoinput");
    case "screen-capture":
      if (typeof navigator.mediaDevices?.getDisplayMedia === "function") return "ask";
      return page.isSecureContext ? "unsupported" : "insecure";
    case "clipboard":
      if (typeof navigator.clipboard?.writeText === "function") return "available";
      return page.isSecureContext ? "unsupported" : "insecure";
    case "notifications": {
      if (!page.isSecureContext) return "insecure";
      const permission = page.Notification?.permission;
      if (permission === undefined) return "unsupported";
      return permission === "granted" ? "available" : permission === "denied" ? "denied" : "ask";
    }
  }
}

async function captureState(page: BrowserSurroundings, name: string, kind: string): Promise<BrowserCapabilityState> {
  const media = page.navigator.mediaDevices;
  // A page opened over plain http from another computer has no `mediaDevices` at all, whatever the browser can do.
  if (typeof media?.getUserMedia !== "function") return page.isSecureContext ? "unsupported" : "insecure";
  const devices = await media.enumerateDevices?.().catch(() => undefined);
  if (devices !== undefined && !devices.some((device) => device.kind === kind)) return "unsupported";
  try {
    const state = (await page.navigator.permissions?.query({ name }))?.state;
    return state === "granted" ? "available" : state === "denied" ? "denied" : "ask";
  } catch {
    // Some browsers do not answer for this permission by name. They ask on first use, which is what "ask" means.
    return "ask";
  }
}
