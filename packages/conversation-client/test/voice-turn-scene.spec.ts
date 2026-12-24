import { describe, expect, it } from "vitest";

import type { TurnSceneFromPage } from "@clarkcant/contracts";

import { createVoiceTurnScene } from "../src/voice-turn-scene.ts";
import type { Press } from "../src/workspace/turn-presses.ts";
import type { TurnScreen } from "../src/workspace/turn-screen.ts";

/** A page whose clock, audio thread and screen are the test's own. */
function page() {
  const sent: TurnSceneFromPage[] = [];
  const markers: number[] = [];
  const asked: (number | null)[] = [];
  let clock = 0;
  let press: ((press: Press) => void) | undefined;
  const screen: TurnScreen = {
    clientId: "client_here",
    remember: (heard) => {
      press = heard;
      return () => void (press = undefined);
    },
    at: (time) => {
      asked.push(time);
      return null;
    },
    forMessage: () => undefined,
    captures: async (conversationId, count) => (count === 2 ? { attachmentIds: ["att_1", "att_2"], refused: null } : count === 1 ? Promise.reject(new Error(conversationId)) : { attachmentIds: [], refused: "off" }),
    show: () => undefined,
  };
  const scene = createVoiceTurnScene({ screen, conversationId: "conv_here", send: (frame) => void sent.push(frame), mark: (marker) => void markers.push(marker), now: () => clock });
  scene.begin();
  return {
    scene,
    sent,
    asked,
    /** A tenth of a second of sound, at the moment it leaves. */
    audio(at: number) {
      clock = at;
      scene.sent(1_600);
    },
    at: (time: number) => void (clock = time),
    press: (ref: string, at: number) => press?.({ ref, label: ref, at }),
    /** The audio thread answers what it was asked first. */
    echo: () => scene.marked(markers.shift() ?? 0),
  };
}
const of = <T extends TurnSceneFromPage["type"]>(sent: readonly TurnSceneFromPage[], type: T) => sent.filter((frame): frame is Extract<TurnSceneFromPage, { type: T }> => frame.type === type);

describe("the page's account of a spoken sentence", () => {
  it("says once when the words that became final began, and forgets it when the microphone is let go", () => {
    const { scene, audio } = page();
    for (const at of [1_000, 1_100, 1_200, 5_000]) audio(at);
    expect(scene.began()).toBeUndefined();
    scene.frame({ type: "turn-scene-ask", version: 1, turn: 1, sample: 2_400 });
    scene.frame({ type: "turn-scene-ask", version: 1, turn: 2, sample: 3_200 });
    expect(scene.began()).toBe(1_050);
    expect(scene.began()).toBeUndefined();
    scene.frame({ type: "turn-scene-ask", version: 1, turn: 3, sample: 3_200 });
    scene.setMuted(true);
    expect(scene.began()).toBeUndefined();
  });

  it("leaves out noise that never became words, and keeps a sentence together through a pause once its words have begun", () => {
    const { scene, audio } = page();
    for (const at of [1_000, 1_100, 9_000, 9_100, 17_000]) audio(at);
    // A door, and eight seconds later a sentence.
    scene.frame({ type: "turn-scene-ask", version: 1, turn: 1, sample: 1_600 });
    scene.frame({ type: "turn-scene-ask", version: 1, turn: 2, sample: 4_800 });
    expect(scene.began()).toBe(9_000);
    scene.frame({ type: "turn-scene-ask", version: 1, turn: 3, sample: 6_400 });
    scene.words();
    scene.frame({ type: "turn-scene-ask", version: 1, turn: 4, sample: 8_000 });
    expect(scene.began()).toBe(9_100);
  });

  it("turns the sample speech began at into the moment it was heard, whenever it is asked", () => {
    const { scene, audio, asked } = page();
    for (const at of [1_000, 1_100, 1_200, 5_000]) audio(at);
    scene.frame({ type: "turn-scene-ask", version: 1, turn: 1, sample: 2_400 });
    scene.frame({ type: "turn-scene-ask", version: 1, turn: 2, sample: 3_200 });
    // Not known, and not sent yet: there is no such moment, so the page says what it shows and not when.
    scene.frame({ type: "turn-scene-ask", version: 1, turn: 3, sample: null });
    scene.frame({ type: "turn-scene-ask", version: 1, turn: 4, sample: 9_999 });
    expect(asked).toEqual([1_050, 1_100, null, null]);
  });

  it("hears nothing from before it began to listen, however early the first sound arrives", () => {
    const { scene, audio, asked, at } = page();
    // A tenth of a second of sound, in after 95 ms: the sound card was ahead, and nobody spoke before the start.
    audio(95);
    scene.frame({ type: "turn-scene-ask", version: 1, turn: 1, sample: 0 });
    scene.frame({ type: "turn-scene-ask", version: 1, turn: 2, sample: 1_600 });
    at(1_000);
    scene.setMuted(true);
    at(2_000);
    scene.setMuted(false);
    audio(2_060);
    scene.frame({ type: "turn-scene-ask", version: 1, turn: 3, sample: 1_700 });
    // Said before the mute, which forgot what was on the screen then. It is not moved to after it.
    scene.frame({ type: "turn-scene-ask", version: 1, turn: 4, sample: 1_600 });
    expect(asked).toEqual([0, 95, 2_000, 95]);
  });

  it("gives each press the audio from before it, though the page only got to it later", () => {
    const { sent, audio, press, echo } = page();
    audio(100);
    audio(200);
    audio(300);
    // Both waited in the page's queue behind the sound that followed them.
    press("item:sitem_a", 150);
    press("item:sitem_b", 250);
    echo();
    audio(400);
    echo();
    expect(of(sent, "turn-press").map(({ sequence, since, through, ref }) => [sequence, since, through, ref])).toEqual([
      [1, 1_600, 4_800, "item:sitem_a"],
      [2, 3_200, 6_400, "item:sitem_b"],
    ]);
  });

  it("says how many presses there were only once every one of them has left", () => {
    const { scene, sent, press, echo } = page();
    press("item:sitem_a", 10);
    press("item:sitem_b", 20);
    scene.frame({ type: "turn-presses-ask", version: 1, turn: 1 });
    echo();
    expect(of(sent, "turn-presses-sent")).toEqual([]);
    echo();
    expect(sent.map((frame) => frame.type)).toEqual(["turn-press", "turn-press", "turn-presses-sent"]);
    expect(of(sent, "turn-presses-sent")).toEqual([{ type: "turn-presses-sent", version: 1, turn: 1, sequence: 2 }]);
  });

  it("leaves a file's marker to whoever chose the file", () => {
    const { scene } = page();
    expect(scene.marked(3)).toBe(false);
    expect(scene.marked(-9)).toBe(true);
  });

  it("brings pictures when it is asked, says why when it cannot, and never leaves the node waiting", async () => {
    const { scene, sent } = page();
    for (const [turn, count] of [[1, 2], [2, null], [3, 1]] as const) scene.frame({ type: "turn-captures-ask", version: 1, turn, count });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(of(sent, "turn-captures").toSorted((a, b) => a.turn - b.turn).map(({ attachmentIds, refused }) => [attachmentIds, refused])).toEqual([
      [["att_1", "att_2"], null],
      [[], "off"],
      [[], "failed"],
    ]);
  });
});
