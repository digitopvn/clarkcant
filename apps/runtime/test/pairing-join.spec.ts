import { afterEach, describe, expect, it } from "vitest";

import {
  decodePairingCode,
  encodePairingCode,
  pairingInviteAnswerSchema,
  pairingJoinAnswerSchema,
  pairingListSchema,
} from "@clarkcant/contracts";

import { joinWithCode } from "../src/pairing-join.ts";
import { type PairingDeps, createInvite } from "../src/peers.ts";
import { type LiveNode, call, identityOf, liveNodes } from "./live-nodes.ts";

/**
 * Pairing two machines with one piece of text carried from one screen to the other, over real HTTP between real nodes.
 *
 * The code only introduces them. Every test here also holds the other half: that nothing is trusted, and nothing can be
 * asked of the other machine, until a person said yes on each side.
 */

/** What the two say to each other while pairing, as somebody between them could read and change it. */
interface Sent {
  compares?: boolean;
  salt?: string;
  tokenHash?: string;
  node: { tokenHash: string; endpoint: string };
}

const nodes = liveNodes();

afterEach(async () => {
  await nodes.stopAll();
});

async function codeFrom(node: LiveNode, endpoint = node.base): Promise<string> {
  const made = await call(node, "/peers/invites", { body: { endpoint }, token: node.token });
  expect(made.status).toBe(201);
  return pairingInviteAnswerSchema.parse(made.body).code;
}

function join(node: LiveNode, code: string) {
  return call(node, "/peers/join", { body: { code, endpoint: node.base }, token: node.token });
}

async function machinesOf(node: LiveNode) {
  const listed = await call(node, "/peers", { method: "GET", token: node.token });
  expect(listed.status).toBe(200);
  return pairingListSchema.parse(listed.body).peers;
}

/** The code with one thing in it changed: what a person who was sent somewhere else would be holding. */
function altered(code: string, change: Partial<NonNullable<ReturnType<typeof decodePairingCode>>>): string {
  const read = decodePairingCode(code);
  if (read === undefined) throw new Error("the code under test does not read back");
  return encodePairingCode({ ...read, ...change });
}

function pairingDeps(node: LiveNode, now = (): string => new Date().toISOString()): PairingDeps {
  let made = 0;
  return {
    db: node.services.runtime.db,
    identity: identityOf(node),
    now: now as PairingDeps["now"],
    newId: () => `id_${String((made += 1))}`,
  } as PairingDeps;
}

describe("pairing two machines with a code", () => {
  it("introduces each to the other and trusts neither until a person confirmed it on both", async () => {
    const desk = await nodes.start("Desk");
    const studio = await nodes.start("Studio");

    // A line break, as a terminal or a chat app puts in, does not spoil it.
    const code = await codeFrom(desk);
    const joined = await join(studio, `  ${code.slice(0, 40)}\n${code.slice(40)}  `);
    expect(joined.status).toBe(201);
    const answer = pairingJoinAnswerSchema.parse(joined.body);
    expect(answer.peer).toMatchObject({ label: "Desk", fingerprint: identityOf(desk).fingerprint, trustedAt: null });
    expect(answer.self).toMatchObject({ label: "Studio", fingerprint: identityOf(studio).fingerprint });

    // Both now show the same number, which is what a person compares.
    const [shownHere, shownThere] = [(await machinesOf(desk))[0]?.comparison, (await machinesOf(studio))[0]?.comparison];
    expect(shownHere).toMatch(/^\d{4}(?: \d{4}){4}$/u);
    expect(shownThere).toBe(shownHere);
    expect(await machinesOf(desk)).toMatchObject([{ label: "Studio", fingerprint: identityOf(studio).fingerprint, trustedAt: null }]);
    expect(await machinesOf(studio)).toMatchObject([{ label: "Desk", fingerprint: identityOf(desk).fingerprint, trustedAt: null }]);

    // The answer to the person carries neither the key nor anything that opens a door.
    expect(JSON.stringify(joined.body)).not.toMatch(/tokenHash|publicKey|localToken/);

    for (const [here, there] of [[desk, studio], [studio, desk]] as const) {
      const confirmed = await call(here, `/peers/${identityOf(there).nodeId}/confirm`, {
        body: { fingerprint: identityOf(there).fingerprint, comparison: shownHere },
        token: here.token,
      });
      expect(confirmed.status).toBe(200);
      expect((await machinesOf(here))[0]?.trustedAt).not.toBeNull();
    }
  });

  it("does not confirm a machine whose fingerprint is not the one the person compared", async () => {
    const desk = await nodes.start("Desk");
    const studio = await nodes.start("Studio");
    expect((await join(studio, await codeFrom(desk))).status).toBe(201);

    const confirmed = await call(studio, `/peers/${identityOf(desk).nodeId}/confirm`, {
      body: { fingerprint: identityOf(studio).fingerprint },
      token: studio.token,
    });
    expect(confirmed).toMatchObject({ status: 409, body: { code: "FINGERPRINT_MISMATCH" } });
    expect((await machinesOf(studio))[0]?.trustedAt).toBeNull();
  });

  /** Desk made the code and Studio joins, with somebody between them who may change what either sends. */
  type Change = { asked?: (body: Sent) => void; answered?: (body: Sent) => void };

  async function joinThrough(change: Change, codeOf: (desk: LiveNode) => string | Promise<string> = codeFrom) {
    const desk = await nodes.start("Desk");
    const studio = await nodes.start("Studio");
    const outcome = await joinWithCode(pairingDeps(studio), { code: await codeOf(desk), endpoint: studio.base }, {
      fetchImpl: async (url, init) => {
        const asked = JSON.parse(String(init?.body)) as Sent;
        change.asked?.(asked);
        const answer = await fetch(url, { ...init, body: JSON.stringify(asked) });
        const answered = (await answer.json()) as Sent;
        change.answered?.(answered);
        return new Response(JSON.stringify(answered), { status: answer.status });
      },
    });
    return { desk, studio, outcome };
  }

  async function joinedThrough(change: Change, codeOf?: (desk: LiveNode) => string) {
    const { desk, studio, outcome } = await joinThrough(change, codeOf);
    expect(outcome.ok).toBe(true);
    const [here, there] = [(await machinesOf(desk))[0], (await machinesOf(studio))[0]];
    if (here === undefined || there === undefined) throw new Error("one of the two wrote nothing down");
    return { desk, studio, here, there };
  }

  it("shows two different numbers once anything the two sent each other was changed on the way", async () => {
    const other = "0".repeat(64);
    const unchanged = await joinedThrough({});
    expect(unchanged.here.comparison).toBe(unchanged.there.comparison);
    const changes: Record<string, Parameters<typeof joinedThrough>[0]> = {
      "the token hash of the one that joins": { asked: (body) => { body.node.tokenHash = other; } },
      "the address of the one that joins": { asked: (body) => { body.node.endpoint = "http://10.0.0.66:8765"; } },
      "the token hash of the one that made the code": { answered: (body) => { body.tokenHash = other; } },
      "the random value": { answered: (body) => { body.salt = other.slice(0, 32); } },
    };
    for (const [what, change] of Object.entries(changes)) {
      const { desk, studio, here, there } = await joinedThrough(change);
      expect(here.comparison, what).not.toBeNull();
      expect(there.comparison, what).not.toBeNull();
      expect(here.comparison, what).not.toBe(there.comparison);
      // The fingerprints say nothing of it: they are the right ones on both screens.
      expect([here.fingerprint, there.fingerprint], what).toEqual([identityOf(studio).fingerprint, identityOf(desk).fingerprint]);
    }
  });

  it("tells a machine that shows no number apart from one that was compared, on whichever side it is", async () => {
    // A build from before the number does not ask for one, and one that made the code does not answer with one.
    const olderCode = (desk: LiveNode) => encodePairingCode(createInvite(pairingDeps(desk), { endpoint: desk.base }));
    const olderJoins = await joinedThrough({ asked: (body) => { delete body.compares; } }, olderCode);
    expect([olderJoins.here.comparison, olderJoins.there.comparison]).toEqual([null, null]);
    const olderMade = await joinedThrough({ answered: (body) => { delete body.salt; } }, olderCode);
    expect(olderMade.there.comparison).toBeNull();
    // What this machine does not know it does not take for compared: a confirmation that names a number is refused.
    const { studio, desk } = olderMade;
    const confirm = (body: object) => call(studio, `/peers/${identityOf(desk).nodeId}/confirm`, { body, token: studio.token });
    expect(await confirm({ comparison: olderMade.here.comparison })).toMatchObject({ status: 409, body: { code: "COMPARISON_MISMATCH" } });
    expect((await machinesOf(studio))[0]?.trustedAt).toBeNull();
    expect((await confirm({ comparison: null })).status).toBe(200);
  });

  it("pairs with nothing when somebody in between makes a machine that shows a number look like one that does not", async () => {
    const changes: Change[] = [{ asked: (body) => { delete body.compares; } }, { answered: (body) => { delete body.salt; } }, { answered: (body) => { body.salt = "none"; } }];
    for (const change of changes) {
      const { studio, outcome } = await joinThrough(change);
      expect(outcome).toMatchObject({ ok: false, code: "COMPARISON_MISSING" });
      expect(await machinesOf(studio)).toEqual([]);
    }
  });

  it("does not use a code long after it ran out, whoever answers for the machine that made it", async () => {
    const desk = await nodes.start("Desk");
    const studio = await nodes.start("Studio");
    // Somebody in between took the code while it was good, and has looked since then for an answer that makes the numbers equal.
    const code = await codeFrom(desk);
    const asked: string[] = [];
    const joinAfter = (minutes: number) => joinWithCode(
      { ...pairingDeps(studio), now: (() => new Date(Date.now() + minutes * 60_000).toISOString()) as PairingDeps["now"] },
      { code, endpoint: studio.base },
      { fetchImpl: (url, init) => { asked.push(String(url)); return fetch(url, init); } },
    );
    expect(await joinAfter(24 * 60)).toMatchObject({ ok: false, code: "INVITE_EXPIRED" });
    expect(asked).toEqual([]);
    expect(await machinesOf(studio)).toEqual([]);
    // Two machines' clocks are seldom equal, so one that is a little ahead still pairs.
    expect(await joinAfter(30)).toMatchObject({ ok: true });
  });

  it("does not confirm by a number that is no longer the one shown, nor by none where there is one", async () => {
    const { desk, studio } = await joinedThrough({});
    for (const comparison of ["0000 0000 0000 0000 0000", null]) {
      const confirmed = await call(studio, `/peers/${identityOf(desk).nodeId}/confirm`, { body: { comparison }, token: studio.token });
      expect(confirmed).toMatchObject({ status: 409, body: { code: "COMPARISON_MISMATCH" } });
    }
    expect((await machinesOf(studio))[0]?.trustedAt).toBeNull();
  });

  it("does not confirm without being told which number was compared, where there is one", async () => {
    const { desk, studio } = await joinedThrough({});
    for (const body of [{}, { fingerprint: identityOf(desk).fingerprint }]) {
      const confirmed = await call(studio, `/peers/${identityOf(desk).nodeId}/confirm`, { body, token: studio.token });
      expect(confirmed).toMatchObject({ status: 400, body: { code: "COMPARISON_NEEDED" } });
    }
    expect((await machinesOf(studio))[0]?.trustedAt).toBeNull();
  });

  it("takes a code once", async () => {
    const desk = await nodes.start("Desk");
    const studio = await nodes.start("Studio");
    const laptop = await nodes.start("Laptop");
    const code = await codeFrom(desk);
    expect((await join(studio, code)).status).toBe(201);

    expect(await join(laptop, code)).toMatchObject({ status: 409, body: { code: "INVITE_ALREADY_CLAIMED" } });
    expect(await machinesOf(laptop)).toEqual([]);
    expect(await machinesOf(desk)).toHaveLength(1);
  });

  it("refuses the person's own code, text that is no code, and a code the other machine never made", async () => {
    const desk = await nodes.start("Desk");
    const studio = await nodes.start("Studio");
    const code = await codeFrom(desk);

    expect(await join(desk, code)).toMatchObject({ status: 409, body: { code: "OWN_INVITE" } });
    for (const text of ["", "hello", "clark-pair-", `${code.slice(0, -12)}`, "clark-pair-bm90IGpzb24"]) {
      expect(await join(studio, text), text).toMatchObject({ status: 400, body: { code: "CODE_UNREADABLE" } });
    }
    expect(await join(studio, altered(code, { inviteId: "inv_made_up" }))).toMatchObject({ status: 409, body: { code: "INVITE_UNKNOWN" } });
    expect(await machinesOf(studio)).toEqual([]);
    expect(await machinesOf(desk)).toEqual([]);
  });

  it("pairs with nothing when the machine that answers is not the one that made the code", async () => {
    const desk = await nodes.start("Desk");
    const studio = await nodes.start("Studio");
    const code = altered(await codeFrom(desk), { fingerprint: identityOf(studio).fingerprint });

    expect(await join(studio, code)).toMatchObject({ status: 409, body: { code: "FINGERPRINT_MISMATCH" } });
    expect(await machinesOf(studio)).toEqual([]);
  });

  it("says the other machine did not answer, without repeating the code", async () => {
    const desk = await nodes.start("Desk");
    const studio = await nodes.start("Studio");
    const code = await codeFrom(desk);
    await desk.stop();

    const refused = await join(studio, code);
    expect(refused).toMatchObject({ status: 502, body: { code: "UNREACHABLE" } });
    expect(JSON.stringify(refused.body)).not.toContain(decodePairingCode(code)?.inviteId);
    expect(await machinesOf(studio)).toEqual([]);
  });

  it("asks for an address the other machine can reach when this one only knows its loopback name", async () => {
    const studio = await nodes.start("Studio");
    const contacted: string[] = [];
    const elsewhere = encodePairingCode({
      inviteId: "inv_1" as never,
      issuerNodeId: "node_elsewhere" as never,
      endpoint: "https://desk.example.test",
      fingerprint: "ABCD EFGH IJKL MNOP QRST",
      expiresAt: new Date(Date.now() + 60_000).toISOString() as never,
    });
    const outcome = await joinWithCode(pairingDeps(studio), { code: elsewhere, endpoint: studio.base }, {
      fetchImpl: (url) => {
        contacted.push(String(url));
        return Promise.reject(new Error("nothing should be asked"));
      },
    });
    expect(outcome).toMatchObject({ ok: false, code: "ENDPOINT_NEEDED" });
    // Left out, the same is asked for: a loopback name is not something this node offers by itself.
    expect(await call(studio, "/peers/join", { body: { code: elsewhere }, token: studio.token })).toMatchObject({
      status: 400,
      body: { code: "ENDPOINT_NEEDED" },
    });
    expect(contacted).toEqual([]);
  });

  it("introduces itself over https as it does over http, to the address in the code and nowhere it is sent on to", async () => {
    const studio = await nodes.start("Studio");
    const seen: { url: string; redirect: string | undefined }[] = [];
    const code = encodePairingCode({
      inviteId: "inv_1" as never,
      issuerNodeId: "node_elsewhere" as never,
      endpoint: "https://desk.example.test:8443",
      fingerprint: "ABCD EFGH IJKL MNOP QRST",
      expiresAt: new Date(Date.now() + 60_000).toISOString() as never,
    });
    const outcome = await joinWithCode(pairingDeps(studio), { code, endpoint: "https://studio.example.test" }, {
      fetchImpl: (url, init) => {
        seen.push({ url: String(url), redirect: init?.redirect });
        return Promise.resolve(new Response(JSON.stringify({ code: "INVITE_EXPIRED" }), { status: 410 }));
      },
    });
    expect(seen).toEqual([{ url: "https://desk.example.test:8443/peers/claim", redirect: "error" }]);
    expect(outcome).toMatchObject({ ok: false, code: "INVITE_EXPIRED" });
  });

  it("is a decision of the machine's own person: no token, no pairing", async () => {
    const desk = await nodes.start("Desk");
    const studio = await nodes.start("Studio");
    const code = await codeFrom(desk);
    expect((await call(studio, "/peers/join", { body: { code, endpoint: studio.base } })).status).toBe(401);
    expect(await machinesOf(studio)).toEqual([]);
  });
});
