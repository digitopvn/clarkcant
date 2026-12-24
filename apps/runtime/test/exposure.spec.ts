import { describe, expect, it } from "vitest";

import { type BindRequest, LOOPBACK_ONLY, clientAddress, decideBind, isPrivateAddress, pageAddress } from "../src/exposure.ts";

/** Where a node may listen, and which names a browser may use for it. */
const ask = (request: Partial<BindRequest>): ReturnType<typeof decideBind> =>
  decideBind({ host: "127.0.0.1", trustedNetwork: false, allowPublicBind: false, ...request });

describe("where a node may listen", () => {
  it("listens on this machine without being asked anything, and answers browsers on loopback only", () => {
    for (const host of ["127.0.0.1", "::1", "localhost"]) expect(ask({ host })).toEqual({ ok: true, exposure: LOOPBACK_ONLY });
    expect(ask({ host: "0.0.0.0", socket: "/run/clark.sock" })).toEqual({ ok: true, exposure: LOOPBACK_ONLY });
  });

  it("refuses a network address nobody said how to protect, and says what would", () => {
    for (const host of ["0.0.0.0", "::", "192.168.1.20", "203.0.113.5"]) {
      const decision = ask({ host });
      expect(decision.ok).toBe(false);
      const message = decision.ok ? "" : decision.message;
      for (const said of [`Refusing to bind ${host}`, "--public-origin", "--trusted-network", "--allow-public-bind"]) expect(message).toContain(said);
    }
  });

  it("takes a trusted network only as the one private address it gives this machine", () => {
    expect(ask({ host: "100.101.102.103", trustedNetwork: true })).toMatchObject({ ok: true, exposure: { trustedHosts: ["100.101.102.103"] } });
    for (const host of ["0.0.0.0", "::", "203.0.113.5", "clark.example.com"]) {
      const decision = ask({ host, trustedNetwork: true });
      expect([host, decision.ok]).toEqual([host, false]);
      expect(decision.ok ? "" : decision.message).toContain("private address");
    }
  });

  it("takes a public origin only as an https address with nothing after it", () => {
    // The slash a browser's address bar adds is dropped, or no page's own address would ever be the declared one.
    for (const publicOrigin of ["https://clark.example.com", "https://clark.example.com/"]) {
      expect(ask({ host: "0.0.0.0", publicOrigin })).toMatchObject({
        ok: true,
        exposure: { publicOrigin: "https://clark.example.com", trustedHosts: [] },
      });
    }
    const refused = [
      "http://clark.example.com", "http://clark.example.com/", "https://clark.example.com/app", "https://clark.example.com//",
      "https://clark.example.com/?a=b", "https://clark.example.com/#a", "https://me:pw@clark.example.com/", "clark.example.com",
    ];
    for (const publicOrigin of refused) {
      expect([publicOrigin, ask({ publicOrigin }).ok]).toEqual([publicOrigin, false]);
    }
  });

  it("starts on an acknowledgement alone, and says browsers cannot sign in from the network", () => {
    const decision = ask({ host: "0.0.0.0", allowPublicBind: true });
    expect(decision).toMatchObject({ ok: true, exposure: LOOPBACK_ONLY });
    expect(decision.ok ? decision.note : "").toContain("only through a loopback address");
  });
});

describe("the name a browser used", () => {
  const trusted = { trustedHosts: ["100.101.102.103"] };
  const declared = { publicOrigin: "https://clark.example.com", trustedHosts: [] };

  it("is accepted when somebody declared it", () => {
    expect(pageAddress(LOOPBACK_ONLY, { host: "localhost:8765" })).toEqual({ ok: true, secure: false, origin: "http://localhost:8765" });
    expect(pageAddress(LOOPBACK_ONLY, { host: "[::1]:8765" })).toMatchObject({ ok: true });
    expect(pageAddress(trusted, { host: "100.101.102.103:8765", origin: "http://100.101.102.103:8765" })).toMatchObject({ ok: true, secure: false });
    expect(pageAddress(declared, { host: "clark.example.com", origin: "https://clark.example.com" })).toEqual({
      ok: true,
      secure: true,
      origin: "https://clark.example.com",
    });
    // A proxy may write the default port out, and the browser never does.
    expect(pageAddress(declared, { host: "clark.example.com:443", origin: "https://clark.example.com" })).toMatchObject({ ok: true });
  });

  it("is refused when nobody did", () => {
    for (const host of ["evil.example", "127.0.0.1.evil.example", "100.101.102.103", "", "a b", "user@localhost", undefined]) {
      expect([host, pageAddress(LOOPBACK_ONLY, { host })]).toEqual([host, { ok: false, why: "host" }]);
    }
  });

  it("is not enough for a page from somewhere else", () => {
    const host = "127.0.0.1:8765";
    for (const headers of [
      { host, origin: "http://127.0.0.1:9999" },
      { host, origin: "https://127.0.0.1:8765" },
      { host, origin: "null" },
      { host, "sec-fetch-site": "cross-site" },
      { host, "sec-fetch-site": "same-site" },
    ]) {
      expect(pageAddress(LOOPBACK_ONLY, headers)).toEqual({ ok: false, why: "origin" });
    }
    // An address typed into the bar has no page behind it, and neither does a program's request.
    expect(pageAddress(LOOPBACK_ONLY, { host, "sec-fetch-site": "none" })).toMatchObject({ ok: true });
  });
});

describe("whose attempt it was", () => {
  const declared = { publicOrigin: "https://clark.example.com", trustedHosts: [] };

  it("is the address the proxy saw, and only behind a proxy somebody declared", () => {
    const headers = { "x-forwarded-for": "198.51.100.1, 203.0.113.9" };
    expect(clientAddress(declared, { remoteAddress: "172.18.0.2", headers })).toBe("203.0.113.9");
    expect(clientAddress(declared, { remoteAddress: "::ffff:172.18.0.2", headers })).toBe("203.0.113.9");
    expect(clientAddress(LOOPBACK_ONLY, { remoteAddress: "127.0.0.1", headers })).toBe("127.0.0.1");
    expect(clientAddress(declared, { remoteAddress: "203.0.113.50", headers })).toBe("203.0.113.50");
    expect(clientAddress(declared, { remoteAddress: "172.18.0.2", headers: { "x-forwarded-for": "not an address" } })).toBe("172.18.0.2");
  });

  it("knows a private address from a public one", () => {
    for (const address of ["10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.0.9", "100.64.0.1", "169.254.1.1", "127.0.0.1", "fd00::1", "fe80::1", "::1"]) {
      expect([address, isPrivateAddress(address)]).toEqual([address, true]);
    }
    for (const address of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "2001:db8::1", "example.com", ""]) {
      expect([address, isPrivateAddress(address)]).toEqual([address, false]);
    }
  });
});
