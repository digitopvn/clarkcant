import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MACHINE_SURFACES, SCREEN_LIMITS, isPersonOnlyRoute, screenAnswerSchema, type ScreenAnswer, type ScreenReport } from "@clarkcant/contracts";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { type GatewayResponse, handleRequest } from "../src/gateway.ts";
import { routeAccess } from "../src/routes/access.ts";
import { type NodeServices, bootNodeServices } from "../src/services.ts";

/**
 * One person, several screens: which one has the microphone, which one hears that it moved, and which one shows a
 * notice. Asked over the routes, with a clock of the test's own.
 */

const DESKTOP = "client_desktop";
const PHONE = "client_phone";
const TABLET = "client_tablet";

let dir: string;
let services: NodeServices;
let now: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-screens-"));
  now = Date.parse("2026-12-01T09:00:00.000Z");
  services = bootNodeServices({ dataDir: dir, label: "screens test node" });
});
afterEach(async () => {
  services.runtime.close();
  await removeTestDirectory(dir);
});

const later = (ms: number): void => void (now += ms);

function call(method: string, path: string, body?: unknown, surface?: string): Promise<GatewayResponse> {
  return handleRequest(
    { services, now: () => new Date(now).toISOString() as never },
    {
      method,
      path,
      query: {},
      headers: {
        authorization: `Bearer ${services.runtime.identity.localToken}`,
        ...(surface === undefined ? {} : { "x-clarkcant-surface": surface }),
      },
      body: body === undefined ? "" : JSON.stringify(body),
    } as never,
  );
}

const answerOf = (response: GatewayResponse): ScreenAnswer => {
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return screenAnswerSchema.parse(response.body);
};

async function report(clientId: string, said: Partial<ScreenReport> = {}): Promise<ScreenAnswer> {
  const shape = clientId === PHONE ? "phone" : clientId === TABLET ? "tablet" : "desktop";
  return answerOf(await call("PUT", `/workspace/screens/${clientId}`, { v: 1, shape, attended: false, conversationId: "conv_one", voice: false, notifies: true, ...said }));
}
const takeOver = async (clientId: string): Promise<ScreenAnswer> => answerOf(await call("POST", `/workspace/screens/${clientId}/take-over`, { v: 1, shape: "phone" }));

describe("the person's screens", () => {
  it("each hears what the others are doing, the one used last first, and nothing of itself", async () => {
    expect((await report(DESKTOP, { attended: true, voice: true })).others).toEqual([]);
    later(1_000);
    await report(TABLET, { attended: true });
    later(1_000);
    const { others } = await report(PHONE, { attended: true });
    expect(others.map(({ shape, voice, conversationId }) => ({ shape, voice, conversationId }))).toEqual([
      { shape: "tablet", voice: false, conversationId: "conv_one" },
      { shape: "desktop", voice: true, conversationId: "conv_one" },
    ]);
  });

  it("opening one while another is talking changes nothing there", async () => {
    await report(DESKTOP, { attended: true, voice: true });
    await report(PHONE, { attended: true });
    expect((await report(DESKTOP, { voice: true })).movedTo).toBeNull();
  });

  it("taking over tells the screen that was talking, and the phone waits until it has let go", async () => {
    await report(DESKTOP, { attended: true, voice: true });
    await report(PHONE, { attended: true });
    expect((await takeOver(PHONE)).others[0]).toMatchObject({ shape: "desktop", voice: true });
    // Told again for as long as it still has the microphone: an answer can be lost.
    expect((await report(DESKTOP, { voice: true })).movedTo).toMatchObject({ shape: "phone" });
    expect((await report(DESKTOP, { voice: true })).movedTo).toMatchObject({ shape: "phone" });
    expect((await report(DESKTOP)).movedTo).toBeNull();
    expect((await report(PHONE, { attended: true })).others[0]?.voice).toBe(false);
    expect((await report(PHONE, { attended: true, voice: true })).movedTo).toBeNull();
    // And back again, the same way.
    await takeOver(DESKTOP);
    await report(DESKTOP, { attended: true, voice: true });
    expect((await report(PHONE, { voice: true })).movedTo).toMatchObject({ shape: "desktop" });
  });

  it("a microphone opened without asking does not take the talk, and is told who has it", async () => {
    await report(PHONE, { attended: true });
    await report(DESKTOP, { attended: true, voice: true });
    // The phone had not heard of the computer when it was pressed.
    expect((await report(PHONE, { attended: true, voice: true })).movedTo).toMatchObject({ shape: "desktop" });
    expect((await report(DESKTOP, { attended: true, voice: true })).movedTo, "nobody is cut off without having been asked").toBeNull();
    // It let go, and the person chose the phone.
    await report(PHONE, { attended: true });
    await takeOver(PHONE);
    expect((await report(PHONE, { attended: true, voice: true })).movedTo).toBeNull();
    expect((await report(DESKTOP, { voice: true })).movedTo).toMatchObject({ shape: "phone" });
  });

  it("of two that take over at once, the later press has it", async () => {
    await report(DESKTOP, { voice: true });
    await takeOver(TABLET);
    await takeOver(PHONE);
    expect((await report(TABLET)).movedTo).toMatchObject({ shape: "phone" });
    expect((await report(PHONE)).movedTo).toBeNull();
  });

  it("a screen that fell silent with its microphone open is not waited for, and is still told when it is back", async () => {
    await report(DESKTOP, { voice: true });
    await takeOver(PHONE);
    later(SCREEN_LIMITS.voiceGoneMs);
    expect((await report(PHONE)).others[0]?.voice).toBe(false);
    await report(PHONE, { voice: true });
    expect((await report(DESKTOP, { voice: true })).movedTo).toMatchObject({ shape: "phone" });
  });

  it("a computer that slept with its microphone open does not take the talk back when it wakes", async () => {
    await report(DESKTOP, { attended: true, voice: true });
    // Closed at the desk, and long enough ago to be forgotten. The person went on with the phone.
    later(SCREEN_LIMITS.goneMs);
    await report(PHONE, { attended: true });
    await report(PHONE, { attended: true, voice: true });
    later(2_000);
    expect((await report(DESKTOP, { voice: true })).movedTo).toMatchObject({ shape: "phone" });
    expect((await report(PHONE, { attended: true, voice: true })).movedTo, "nobody is cut off in the middle of a sentence").toBeNull();
    // It let go. Pressing its microphone asks, like any other press, and the person says "here".
    await report(DESKTOP);
    await takeOver(DESKTOP);
    await report(DESKTOP, { attended: true, voice: true });
    expect((await report(PHONE, { voice: true })).movedTo).toMatchObject({ shape: "desktop" });
  });

  it("the screen that was talking goes on when the node forgot everybody", async () => {
    await report(PHONE);
    expect((await report(DESKTOP, { attended: true, voice: true })).movedTo).toBeNull();
    expect((await report(DESKTOP, { attended: true, voice: true })).movedTo).toBeNull();
  });

  it("a notice is for the one screen the person used last, and for none while they are at one", async () => {
    await report(DESKTOP, { attended: true });
    later(1_000);
    await report(PHONE, { attended: true });
    later(1_000);
    expect((await report(DESKTOP)).tells).toBe(false);
    expect((await report(PHONE)).tells).toBe(true);
    expect((await report(DESKTOP)).tells).toBe(false);

    // The phone may not show any: the desktop does.
    expect((await report(PHONE, { notifies: false })).tells).toBe(false);
    expect((await report(DESKTOP)).tells).toBe(true);

    await report(TABLET, { attended: true, notifies: false });
    for (const clientId of [DESKTOP, PHONE, TABLET]) {
      expect((await report(clientId, clientId === TABLET ? { attended: true, notifies: false } : {})).tells, clientId).toBe(false);
    }
  });

  it("a notice that was shown on one screen is not another's to show once that one has gone", async () => {
    await report(DESKTOP);
    await report(PHONE, { attended: true });
    const notices = ["new:notice:one"];
    expect(await report(DESKTOP, { notices })).toMatchObject({ tells: false, told: [] });
    expect(await report(PHONE, { notices })).toMatchObject({ tells: true, told: [] });
    // Asked again after a lost answer, it is still this screen's.
    expect(await report(PHONE, { notices })).toMatchObject({ tells: true, told: [] });
    await call("DELETE", `/workspace/screens/${PHONE}`);
    later(SCREEN_LIMITS.goneMs);
    expect(await report(DESKTOP, { notices: [...notices, "near-expiry:notice:one"] }), "only the reminder is left to show").toMatchObject({ tells: true, told: notices });
    expect((await call("PUT", `/workspace/screens/${PHONE}`, { v: 1, shape: "phone", attended: false, conversationId: null, voice: false, notifies: true, notices: [""] })).status).toBe(400);
  });

  it("a notice that was put aside for an hour is shown again when it comes back, on whichever screen it is then", async () => {
    const notices = ["new:notice:one"];
    await report(PHONE, { attended: true });
    expect(await report(PHONE, { notices })).toMatchObject({ tells: true, told: [] });
    later(60 * 60_000);
    // The desktop was used since, and is asked for first.
    await report(PHONE);
    await report(DESKTOP, { attended: true });
    expect(await report(PHONE, { notices })).toMatchObject({ tells: false });
    expect(await report(DESKTOP, { notices }), "it comes back under the same name").toMatchObject({ tells: true, told: [] });
    expect(await report(PHONE, { notices }), "and is again one screen's to show").toMatchObject({ tells: false, told: notices });
  });

  it("one that is closed or stops reporting is gone, and the next one is told", async () => {
    await report(PHONE, { attended: true });
    await report(PHONE);
    await report(DESKTOP);
    expect((await call("DELETE", `/workspace/screens/${PHONE}`)).status).toBe(200);
    expect(await report(DESKTOP)).toMatchObject({ others: [], tells: true });
    await report(PHONE, { attended: true });
    later(SCREEN_LIMITS.goneMs);
    expect(await report(DESKTOP)).toMatchObject({ others: [], tells: true });
  });

  it("one that was killed while the person was at it stops holding notices back long before it is forgotten", async () => {
    await report(DESKTOP);
    await report(PHONE, { attended: true });
    expect((await report(DESKTOP)).tells).toBe(false);
    later(SCREEN_LIMITS.attendedGoneMs);
    const { tells, others } = await report(DESKTOP, { attended: false });
    expect(others.map(({ attended }) => attended), "it is still remembered, with nobody at it").toEqual([false]);
    expect(tells, "the phone was used last and could show it, until it is forgotten").toBe(false);
    later(SCREEN_LIMITS.goneMs - SCREEN_LIMITS.attendedGoneMs);
    expect((await report(DESKTOP)).tells).toBe(true);
  });

  it("remembers a bounded number of screens", async () => {
    for (let count = 0; count < SCREEN_LIMITS.screens + 10; count += 1) {
      later(1);
      await report(`client_page${String(count)}`);
    }
    expect((await report(PHONE)).others.length).toBeLessThan(SCREEN_LIMITS.screens);
  });

  it("is the person's own: a program is refused, and so is anything the contract does not name", async () => {
    const path = `/workspace/screens/${PHONE}`;
    expect(routeAccess(path)).toBe("person");
    for (const surface of MACHINE_SURFACES) {
      expect((await call("PUT", path, { v: 1, shape: "phone", attended: true, conversationId: null, voice: true, notifies: false }, surface)).status).toBe(403);
      expect((await call("POST", `${path}/take-over`, { v: 1, shape: "phone" }, surface)).status).toBe(403);
    }
    expect(isPersonOnlyRoute("POST", `${path}/take-over`)).toBe(true);
    expect((await call("PUT", path, { v: 1, shape: "phone", attended: true, conversationId: null, voice: true, notifies: false, approve: true })).status).toBe(400);
    expect((await call("GET", path)).status).toBe(405);
    expect((await call("PUT", "/workspace/screens/not a screen", {})).status).toBe(400);
  });
});
