import { describe, expect, it, vi } from "vitest";

import {
  APP_INTENT_KINDS,
  CONFIRMATION_REQUIRED_KINDS,
  SLASH_COMMANDS,
  SLASH_COMMAND_INTENTS,
  type AppIntentDecision,
  type AppIntentResolution,
  type SettingsTab,
} from "@clarkcant/contracts";

import {
  INTENTS_RUN_AT_ONCE,
  NOT_DESKTOP_SAY,
  clickAppIntent,
  runAppIntent,
  runAppIntentAtOnce,
  runsAtOnce,
  typedCommandRunAtOnce,
  type AppIntentHost,
} from "../src/app-intents.ts";

/**
 * The one executor.
 *
 * The claim worth testing is that a decision is carried out by one function, so a clicked Settings and a
 * spoken one end in the same host call. The second claim is the honest one about limits: a browser cannot
 * move a window, and it says so instead of appearing to have done something.
 */

interface Recorded {
  settings: (SettingsTab | undefined)[];
  home: number;
  picker: number;
  endVoice: number;
  expand: number;
  minimise: number;
  minimal: boolean[];
  fullScreen: boolean[];
  quit: number;
}

function recordingHost(withDesktop = false): { host: AppIntentHost; calls: Recorded } {
  const calls: Recorded = {
    settings: [],
    home: 0,
    picker: 0,
    endVoice: 0,
    expand: 0,
    minimise: 0,
    minimal: [],
    fullScreen: [],
    quit: 0,
  };
  const host: AppIntentHost = {
    openSettings: (tab) => {
      calls.settings.push(tab);
    },
    goHome: () => {
      calls.home += 1;
    },
    openFilePicker: () => {
      calls.picker += 1;
    },
    endVoice: () => {
      calls.endVoice += 1;
    },
    ...(withDesktop
      ? {
          expandWindow: () => {
            calls.expand += 1;
          },
          minimiseWindow: () => {
            calls.minimise += 1;
          },
          setMinimal: (compact: boolean) => {
            calls.minimal.push(compact);
          },
          setFullScreen: (value: boolean) => {
            calls.fullScreen.push(value);
          },
          quit: () => {
            calls.quit += 1;
          },
        }
      : {}),
  };
  return { host, calls };
}

function executable(decision: Omit<AppIntentDecision & { kind: "intent" }, "requiresConfirmation">): AppIntentDecision {
  return { ...decision, requiresConfirmation: false } as AppIntentDecision;
}

describe("carrying out an intent", () => {
  it("sends every kind that needs no window to the host method that means it", async () => {
    const { host, calls } = recordingHost();

    expect((await runAppIntent(executable({ kind: "intent", intent: { kind: "settings.open" }, readBack: "mở" }), host)).ran).toBe(true);
    expect((await runAppIntent(executable({ kind: "intent", intent: { kind: "nav.home" }, readBack: "về" }), host)).ran).toBe(true);
    expect((await runAppIntent(executable({ kind: "intent", intent: { kind: "composer.attach" }, readBack: "tệp" }), host)).ran).toBe(
      true,
    );
    expect((await runAppIntent(executable({ kind: "intent", intent: { kind: "voice.end" }, readBack: "kết" }), host)).ran).toBe(true);

    expect(calls).toMatchObject({ settings: [undefined], home: 1, picker: 1, endVoice: 1 });
  });

  it("carries the tab, so opening Settings and changing tab are one host call", async () => {
    const { host, calls } = recordingHost();

    await runAppIntent(executable({ kind: "intent", intent: { kind: "settings.open" }, readBack: "mở" }), host);
    await runAppIntent(
      executable({ kind: "intent", intent: { kind: "settings.tab", tab: "extensions" }, readBack: "tab" }),
      host,
    );

    // The same method twice: there is no second path for a tab change to drift down.
    expect(calls.settings).toEqual([undefined, "extensions"]);
  });

  it("runs the window commands when the host has them", async () => {
    const { host, calls } = recordingHost(true);

    await runAppIntent(executable({ kind: "intent", intent: { kind: "window.minimal" }, readBack: "thu" }), host);
    await runAppIntent(executable({ kind: "intent", intent: { kind: "window.expand" }, readBack: "mở" }), host);
    await runAppIntent(executable({ kind: "intent", intent: { kind: "window.minimise" }, readBack: "nhỏ" }), host);
    await runAppIntent(executable({ kind: "intent", intent: { kind: "window.fullscreen" }, readBack: "to" }), host);
    await runAppIntent(executable({ kind: "intent", intent: { kind: "window.windowed" }, readBack: "thoát" }), host);

    expect(calls.fullScreen).toEqual([true, false]);
    expect(calls.minimal).toEqual([true]);
    expect(calls.expand).toBe(1);
    expect(calls.minimise).toBe(1);
  });

  it("says a window command needs the desktop app rather than appearing to work", async () => {
    const { host, calls } = recordingHost();

    for (const kind of [
      "window.expand",
      "window.minimise",
      "window.minimal",
      "window.fullscreen",
      "window.windowed",
      "app.quit",
    ] as const) {
      const run = await runAppIntent(executable({ kind: "intent", intent: { kind }, readBack: "ok" }), host);
      expect(run.ran, kind).toBe(false);
      expect(run.say, kind).toBe(NOT_DESKTOP_SAY);
    }

    // Nothing was attempted, so nothing can have half-happened.
    expect(calls).toMatchObject({ expand: 0, minimise: 0, minimal: [], fullScreen: [], quit: 0 });
  });
});

describe("stopping the reply being written", () => {
  it("reaches the same stop the button makes", async () => {
    let stops = 0;
    const host: AppIntentHost = {
      ...recordingHost().host,
      stopTurn: () => {
        stops += 1;
      },
    };

    const run = await runAppIntent(executable({ kind: "intent", intent: { kind: "turn.stop" }, readBack: "dừng" }), host);

    expect(run).toEqual({ ran: true, say: "dừng" });
    expect(stops).toBe(1);
  });

  it("says a host that cannot stop a reply did nothing, rather than reading back a stop", async () => {
    const run = await runAppIntent(
      executable({ kind: "intent", intent: { kind: "turn.stop" }, readBack: "dừng" }),
      recordingHost().host,
    );

    expect(run.ran).toBe(false);
    expect(run.say).not.toBe("dừng");
    expect(run.say).not.toBe(NOT_DESKTOP_SAY);
  });
});

describe("asking Clark about the latest notice", () => {
  it("reaches the inbox's own Ask Clark, and says why when there is nothing to ask about", async () => {
    let asked = 0;
    const host: AppIntentHost = {
      ...recordingHost().host,
      askAboutLatestNotice: async () => {
        asked += 1;
        if (asked > 1) throw new Error("Hộp thư chưa có thông báo nào để hỏi.");
      },
    };
    const decision = executable({ kind: "intent", intent: { kind: "inbox.ask" }, readBack: "hỏi" });

    expect(await runAppIntent(decision, host)).toEqual({ ran: true, say: "hỏi" });
    expect(await runAppIntent(decision, host)).toEqual({ ran: false, say: "Hộp thư chưa có thông báo nào để hỏi." });
  });

  it("is refused by a host with no inbox", async () => {
    const run = await runAppIntent(executable({ kind: "intent", intent: { kind: "inbox.ask" }, readBack: "hỏi" }), recordingHost().host);
    expect(run.ran).toBe(false);
    expect(run.say).not.toBe("hỏi");
  });
});

describe("saying whether a waiting action took effect", () => {
  function answeringHost(): { host: AppIntentHost; answers: string[] } {
    const answers: string[] = [];
    return {
      answers,
      host: {
        ...recordingHost().host,
        recordEffectOutcome: async (effectId, outcome) => {
          answers.push(`${effectId}:${outcome}`);
        },
      },
    };
  }

  it("records the effect the node named, through the same host path the inbox buttons use", async () => {
    const { host, answers } = answeringHost();

    const confirmed = await runAppIntent(
      executable({ kind: "intent", intent: { kind: "effect.confirmed", effectId: "eff_1" }, readBack: "ghi nhận" }),
      host,
    );
    const failed = await runAppIntent(executable({ kind: "intent", intent: { kind: "effect.failed", effectId: "eff_2" }, readBack: "ghi nhận" }), host);

    expect(confirmed).toEqual({ ran: true, say: "ghi nhận" });
    expect(failed).toEqual({ ran: true, say: "ghi nhận" });
    expect(answers).toEqual(["eff_1:confirmed", "eff_2:failed"]);
  });

  it("says what failed when the node would not record it, instead of reading the answer back", async () => {
    const host: AppIntentHost = {
      ...recordingHost().host,
      recordEffectOutcome: async () => {
        throw new Error("Việc đó đã được ghi nhận rồi.");
      },
    };

    const run = await runAppIntent(executable({ kind: "intent", intent: { kind: "effect.confirmed", effectId: "eff_1" }, readBack: "ghi nhận" }), host);

    expect(run).toEqual({ ran: false, say: "Việc đó đã được ghi nhận rồi." });
  });

  it("refuses an answer that arrived as an agent's control, or names no effect", async () => {
    const { host, answers } = answeringHost();

    const fromAgent = await runAppIntent(
      { ...executable({ kind: "intent", intent: { kind: "effect.confirmed", effectId: "eff_1" }, readBack: "ghi nhận" }), controlId: "ctl_1" } as AppIntentDecision,
      host,
    );
    const unnamed = await runAppIntent(executable({ kind: "intent", intent: { kind: "effect.failed" }, readBack: "ghi nhận" }), host);

    expect(fromAgent.ran).toBe(false);
    expect(unnamed.ran).toBe(false);
    expect(answers).toEqual([]);
  });

  it("is refused by a host with no inbox", async () => {
    const run = await runAppIntent(
      executable({ kind: "intent", intent: { kind: "effect.confirmed", effectId: "eff_1" }, readBack: "ghi nhận" }),
      recordingHost().host,
    );
    expect(run.ran).toBe(false);
  });
});

describe("what the executor will not do", () => {
  it("does not act on a question, even for an intent it could otherwise run", async () => {
    const { host, calls } = recordingHost(true);

    const run = await runAppIntent(
      {
        kind: "needs-confirmation",
        intent: { kind: "app.quit" },
        readBack: "Bạn xác nhận chứ?",
        confirmationToken: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
      },
      host,
    );

    // This is the property that stops one spoken sentence from closing the application: the page is handed a
    // question, and a question is not permission, whatever the page does with it.
    expect(run.ran).toBe(false);
    expect(run.say).toBe("Bạn xác nhận chứ?");
    expect(calls.quit).toBe(0);
  });

  it("passes a refusal back as the sentence to say, and does nothing", async () => {
    const { host, calls } = recordingHost();

    const run = await runAppIntent({ kind: "refused", say: "Tôi chưa hiểu câu lệnh đó." }, host);

    expect(run.ran).toBe(false);
    expect(run.say).toBe("Tôi chưa hiểu câu lệnh đó.");
    expect(calls).toMatchObject({ settings: [], home: 0, picker: 0, endVoice: 0 });
  });

  it("uses the read-back it was given, so a node can word it differently", async () => {
    const { host } = recordingHost();
    const run = await runAppIntent(
      executable({ kind: "intent", intent: { kind: "settings.open" }, readBack: "Mở phần cài đặt nhé." }),
      host,
    );
    expect(run.say).toBe("Mở phần cài đặt nhé.");
  });
});

describe("a click on the page's own controls", () => {
  /** A node whose answer arrives only when the test lets it, so a test can act inside the round trip. */
  function slowNode(answer: () => AppIntentResolution | Error) {
    let release: () => void = () => undefined;
    const answered = new Promise<void>((done) => (release = done));
    const ran: AppIntentDecision[] = [];
    const lookupFailures: number[] = [];
    const deps = {
      ask: async () => {
        await answered;
        const value = answer();
        if (value instanceof Error) throw value;
        return value;
      },
      run: (decision: AppIntentDecision) => ran.push(decision),
      onLookupFailed: () => lookupFailures.push(1),
    };
    return { deps, ran, lookupFailures, release };
  }
  const HOME: AppIntentDecision = { kind: "intent", intent: { kind: "nav.home" }, requiresConfirmation: false, readBack: "Going back to the start screen." };

  it("goes home at once, before the node has answered, so what is typed next belongs to the new conversation", async () => {
    const node = slowNode(() => HOME);
    const clicked = clickAppIntent("nav.home", node.deps);
    expect(node.ran).toEqual([{ kind: "intent", intent: { kind: "nav.home" }, requiresConfirmation: false, readBack: "" }]);
    // The node's answer is its record of the click: carrying it out again would restart a second time and empty a
    // composer the person has started typing in.
    node.release();
    await clicked;
    expect(node.ran).toHaveLength(1);
  });

  it("leaves a trace, not a contradiction on screen, if the node ever answered otherwise for a click it already carried out", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const node = slowNode(() => ({ kind: "refused", say: "Không được." }));
      const clicked = clickAppIntent("nav.home", node.deps);
      node.release();
      await clicked;
      // "Refused" said over the start screen would contradict what is on it; the node's answer is logged instead.
      expect(node.ran.map((decision) => decision.kind)).toEqual(["intent"]);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("stays home when the node cannot be asked, keeps a trace, and lets the caller say what was kept in place of the read-back", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const unrecorded: number[] = [];
      const node = slowNode(() => new Error("Failed to fetch"));
      const clicked = clickAppIntent("nav.home", { ...node.deps, onUnrecorded: () => unrecorded.push(1) });
      node.release();
      await clicked;
      expect(node.ran).toHaveLength(1);
      // Not "could not ask the node": the click was carried out, and saying it failed would contradict the screen.
      expect(node.lookupFailures).toEqual([]);
      expect(unrecorded).toEqual([1]);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("says nothing in place of the read-back when the node did answer, whatever it answered", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      for (const answer of [HOME, { kind: "refused", say: "Không được." } as const]) {
        const unrecorded: number[] = [];
        const node = slowNode(() => answer);
        const going = runAppIntentAtOnce("nav.home", { ...node.deps, onUnrecorded: () => unrecorded.push(1) });
        node.release();
        await going;
        expect(unrecorded, answer.kind).toEqual([]);
      }
    } finally {
      warn.mockRestore();
    }
  });

  it("hands the node's own record to a caller that says its read-back, and runs it only once", async () => {
    const recorded: AppIntentDecision[] = [];
    const node = slowNode(() => HOME);
    const going = runAppIntentAtOnce("nav.home", { ...node.deps, onRecorded: (decision) => recorded.push(decision) });
    expect(node.ran).toHaveLength(1);
    expect(recorded).toEqual([]);
    node.release();
    await going;
    expect(recorded).toEqual([HOME]);
    expect(node.ran).toHaveLength(1);
  });

  it("says the read-back or what was kept only while the page is still on the start it made, and what still holds once it moved on", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      for (const answer of [() => HOME, () => new Error("Failed to fetch")]) {
        for (const movedOn of [false, true]) {
          const said: string[] = [];
          let mark = 0;
          const node = slowNode(answer);
          const going = runAppIntentAtOnce("nav.home", {
            ...node.deps,
            onRecorded: () => said.push("recorded"),
            onUnrecorded: () => said.push("unrecorded"),
            onMovedOn: () => said.push("moved on"),
            // Read right after the click ran, as the page's own mark is.
            watchStart: () => {
              const at = mark;
              return () => mark === at;
            },
          });
          // The person sent a message, or left again, before the node answered.
          if (movedOn) mark += 1;
          node.release();
          await going;
          expect(said, `${answer() instanceof Error ? "failed" : "answered"}, moved on: ${String(movedOn)}`).toEqual(movedOn ? ["moved on"] : [answer() instanceof Error ? "unrecorded" : "recorded"]);
        }
      }
      expect(info).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
      info.mockRestore();
    }
  });

  it("waits for the node's decision on any other click, and says when it could not ask", async () => {
    const settings = slowNode(() => ({ kind: "intent", intent: { kind: "canvas.open" }, requiresConfirmation: false, readBack: "" }));
    const opening = clickAppIntent("canvas.open", settings.deps);
    expect(settings.ran).toEqual([]);
    settings.release();
    await opening;
    expect(settings.ran).toHaveLength(1);

    const unreachable = slowNode(() => new Error("Failed to fetch"));
    const failing = clickAppIntent("canvas.open", unreachable.deps);
    unreachable.release();
    await failing;
    expect(unreachable.ran).toEqual([]);
    expect(unreachable.lookupFailures).toEqual([1]);
  });

  it("still opens Settings and the Inbox in a desktop shell when the node cannot be asked", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      for (const kind of ["settings.open", "inbox.open"] as const) {
        const node = slowNode(() => new Error("Failed to fetch"));
        const opening = clickAppIntent(kind, { ...node.deps, managesWindow: true });
        expect(node.ran).toEqual([]);
        node.release();
        await opening;
        expect(node.ran).toMatchObject([{ intent: { kind } }]);
        expect(node.lookupFailures).toEqual([]);
      }
    } finally {
      warn.mockRestore();
    }
  });

  it("opens Settings and the Inbox on the click, without waiting for the node, and only once", async () => {
    for (const kind of ["settings.open", "inbox.open"] as const) {
      const node = slowNode(() => ({ kind: "intent", intent: { kind }, requiresConfirmation: false, readBack: "" }));
      const opening = clickAppIntent(kind, { ...node.deps, ...(kind === "inbox.open" ? { target: { inboxTarget: "waiting" } } : {}) });
      expect(node.ran).toHaveLength(1);
      if (kind === "inbox.open") expect(node.ran[0]).toMatchObject({ intent: { kind, inboxTarget: "waiting" } });
      node.release();
      await opening;
      expect(node.ran).toHaveLength(1);
    }
  });
});

describe("what the page carries out before the node has answered", () => {
  it("never includes an intent the node may ask the person to confirm", () => {
    for (const kind of INTENTS_RUN_AT_ONCE) expect(CONFIRMATION_REQUIRED_KINDS.includes(kind), kind).toBe(false);
    for (const kind of APP_INTENT_KINDS) {
      if (CONFIRMATION_REQUIRED_KINDS.includes(kind)) expect(runsAtOnce(kind), kind).toBe(false);
    }
  });

  it("is /new among the typed commands, the same intent as the logo, and nothing else", () => {
    expect(typedCommandRunAtOnce({ command: "new", argument: "" })).toBe("nav.home");
    const others = SLASH_COMMANDS.filter((command) => command !== "new");
    for (const command of others) expect(typedCommandRunAtOnce({ command, argument: "" }), command).toBeUndefined();
    expect(typedCommandRunAtOnce(undefined)).toBeUndefined();
  });

  it("reads a typed command through the node's own copy of what it stands for, whatever follows it", () => {
    for (const command of SLASH_COMMANDS) {
      const shared = SLASH_COMMAND_INTENTS[command];
      for (const argument of ["", "background", "a title"]) {
        const atOnce = typedCommandRunAtOnce({ command, argument });
        // Never a command the shared reading does not map, and never to another intent than the one it maps to.
        if (atOnce !== undefined) expect(atOnce, `/${command} ${argument}`).toBe(shared);
        if (shared !== undefined && runsAtOnce(shared)) expect(atOnce, `/${command} ${argument}`).toBe(shared);
      }
    }
  });
});
