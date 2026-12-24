import { isIP } from "node:net";

/**
 * Where a node may listen, and the names a browser may reach it by.
 *
 * A node runs commands for its owner, so a listener reachable from a network without encryption is the mistake this
 * exists to refuse. There are three ways to be reachable from somewhere else, and each says who protects the traffic:
 *
 *   - a public origin: TLS ends in front of the node, at an address the operator names (`--public-origin`);
 *   - a trusted network: a private address on a network that is itself the protection, such as a VPN (`--trusted-network`);
 *   - an acknowledgement with no address (`--allow-public-bind`), which is what a container needs, whose own loopback
 *     cannot be reached from outside it. It starts the node and lets no browser sign in anywhere but loopback.
 *
 * The same decision answers the second question. A browser session is a cookie, and a cookie is only as good as the
 * name it was set for: a request that arrives under a name nobody declared is a rebound DNS name or a proxy nobody
 * meant to put there, so the names are a list and everything else is refused.
 */

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
const WILDCARD = new Set(["0.0.0.0", "::", "*", ""]);

export interface Exposure {
  /** The one https origin TLS is terminated at, when there is one. */
  publicOrigin?: string;
  /** Private addresses a browser may use over plain http, because the network is the protection. */
  trustedHosts: readonly string[];
}

export const LOOPBACK_ONLY: Exposure = { trustedHosts: [] };

export type BindDecision = { ok: true; exposure: Exposure; note?: string } | { ok: false; message: string };

export interface BindRequest {
  host: string;
  /** A Unix socket instead of a port: the file's mode is the boundary. */
  socket?: string | undefined;
  publicOrigin?: string | undefined;
  trustedNetwork: boolean;
  allowPublicBind: boolean;
}

export function isLoopbackName(hostname: string): boolean {
  return LOOPBACK.has(hostname.replace(/^\[|\]$/g, "").toLowerCase());
}

/** An address that is not routable on the public internet: RFC 1918, carrier-grade NAT (which VPNs use), link-local, ULA. */
export function isPrivateAddress(address: string): boolean {
  const plain = address.replace(/^::ffff:/i, "");
  if (isIP(plain) === 4) {
    const [a = 0, b = 0] = plain.split(".").map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
  }
  return isIP(plain) === 6 && (plain === "::1" || /^f[cd]/i.test(plain) || /^fe[89ab]/i.test(plain));
}

function readPublicOrigin(value: string): { ok: true; origin: string } | { ok: false; message: string } {
  try {
    const url = new URL(value);
    // An address copied from a browser ends in a slash, which says nothing more than the address without it.
    if (url.protocol === "https:" && [url.origin, `${url.origin}/`].includes(value)) return { ok: true, origin: url.origin };
  } catch {
    // Said below, in the same words as any other value that is not one.
  }
  return {
    ok: false,
    message: `The public origin must be https://host[:port] with no path, because it is where TLS ends; got ${JSON.stringify(value)}.`,
  };
}

export function decideBind(request: BindRequest): BindDecision {
  let publicOrigin: string | undefined;
  if (request.publicOrigin !== undefined && request.publicOrigin !== "") {
    const read = readPublicOrigin(request.publicOrigin);
    if (!read.ok) return read;
    publicOrigin = read.origin;
  }
  const declared = publicOrigin === undefined ? {} : { publicOrigin };

  if (request.socket !== undefined || isLoopbackName(request.host)) {
    return {
      ok: true,
      exposure: { ...declared, trustedHosts: [] },
      ...(publicOrigin === undefined ? {} : { note: `browsers may sign in at ${publicOrigin}, where TLS has to end before it reaches this node` }),
    };
  }

  if (request.trustedNetwork) {
    if (WILDCARD.has(request.host) || !isPrivateAddress(request.host)) {
      return {
        ok: false,
        message:
          `Refusing to bind ${request.host} as a trusted network.\n` +
          "--trusted-network needs the one private address the network gives this machine (for example its VPN address),\n" +
          "so the node is not also reachable on every other network it is connected to.\n",
      };
    }
    return {
      ok: true,
      exposure: { ...declared, trustedHosts: [request.host.toLowerCase()] },
      note: `traffic to ${request.host} is not encrypted by this node; the network is trusted to protect it`,
    };
  }

  if (publicOrigin !== undefined) {
    return {
      ok: true,
      exposure: { publicOrigin, trustedHosts: [] },
      note: `browsers may sign in at ${publicOrigin}, where TLS has to end before it reaches this node; keep port access to this host closed`,
    };
  }

  if (request.allowPublicBind) {
    return {
      ok: true,
      exposure: LOOPBACK_ONLY,
      note:
        "reachable from the network without a declared public origin: browsers can sign in only through a loopback address. " +
        "Pass --public-origin https://… to let them sign in where TLS ends",
    };
  }

  return {
    ok: false,
    message:
      `Refusing to bind ${request.host}.\n` +
      "A node reachable from the network needs TLS or a network that is itself private. Start it with one of:\n" +
      "  --public-origin https://<host>   TLS ends at that address, in front of this node\n" +
      "  --trusted-network                with --host set to this machine's private (VPN) address\n" +
      "  --allow-public-bind              you have arranged protection another way, such as a container port published on loopback\n",
  };
}

/** The name and port of a `Host` header, or `undefined` for one that is not a host. */
function readHost(header: string | undefined): URL | undefined {
  if (header === undefined || header === "" || /[\s/@\\]/.test(header)) return undefined;
  try {
    return new URL(`http://${header}`);
  } catch {
    return undefined;
  }
}

export type PageAddress =
  /** `secure` is whether the browser reached this node over TLS, which decides the cookie's own flags. */
  { ok: true; secure: boolean; origin: string } | { ok: false; why: "host" | "origin" };

/**
 * Whether a request came to a name this node answers browsers on, from a page this node served.
 *
 * `Origin` is absent on a same-origin read and on any request a program makes, and `Sec-Fetch-Site` tells those two
 * from a page elsewhere: a browser always sends it and a page cannot forge it.
 */
export function pageAddress(exposure: Exposure, headers: Record<string, string | string[] | undefined>): PageAddress {
  const one = (name: string): string | undefined => {
    const value = headers[name];
    return Array.isArray(value) ? value[0] : value;
  };
  const host = readHost(one("host"));
  if (host === undefined) return { ok: false, why: "host" };
  const publicHost = exposure.publicOrigin === undefined ? undefined : new URL(exposure.publicOrigin);
  // `new URL` drops a default port, so both sides are compared the way a browser writes them.
  const atPublic = publicHost !== undefined && new URL(`https://${one("host") ?? ""}`).host === publicHost.host;
  if (!atPublic && !isLoopbackName(host.hostname) && !exposure.trustedHosts.includes(host.hostname.replace(/^\[|\]$/g, ""))) {
    return { ok: false, why: "host" };
  }
  const expected = atPublic ? publicHost.origin : `http://${host.host}`;
  const origin = one("origin");
  if (origin !== undefined && origin !== expected) return { ok: false, why: "origin" };
  const site = one("sec-fetch-site");
  if (site !== undefined && site !== "same-origin" && site !== "none") return { ok: false, why: "origin" };
  return { ok: true, secure: atPublic, origin: expected };
}

/**
 * Whether the person who made a request is at this computer, as far as the connection can say: it came over loopback or
 * the owner's socket, and not through the public address, whose proxy may sit on this computer as well.
 */
export function madeOnThisComputer(
  exposure: Exposure,
  input: { remoteAddress: string | undefined; headers: Record<string, string | string[] | undefined> },
): boolean {
  const page = pageAddress(exposure, input.headers);
  if (page.ok && page.secure) return false;
  const from = clientAddress(exposure, input);
  return from === "local" || isLoopbackName(from.replace(/^::ffff:/i, ""));
}

/**
 * Who a request came from, for counting failed sign-ins.
 *
 * Behind a declared public origin every request reaches the node from the proxy, so the address the proxy added last is
 * the client's. The header is believed only then, and only from a private peer: anyone else could write their own.
 */
export function clientAddress(
  exposure: Exposure,
  input: { remoteAddress: string | undefined; headers: Record<string, string | string[] | undefined> },
): string {
  const peer = input.remoteAddress ?? "local";
  if (exposure.publicOrigin === undefined || (peer !== "local" && !isPrivateAddress(peer))) return peer;
  const forwarded = input.headers["x-forwarded-for"];
  const last = (Array.isArray(forwarded) ? forwarded.join(",") : (forwarded ?? "")).split(",").at(-1)?.trim() ?? "";
  return isIP(last) === 0 ? peer : last;
}
