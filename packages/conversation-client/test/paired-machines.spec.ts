import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { PairedMachine } from "@clarkcant/contracts";

import { GatewayError } from "../src/api.ts";
import { LocaleProvider } from "../src/i18n/locale-context.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import { PairedMachinesView, type PairedMachinesViewProps, isPlainAddress, machineName, refusalKey } from "../src/settings/PairedMachines.tsx";

/** The person's other computers: which are paired, which wait to be compared, and how two are introduced. */

const machine = (more: Partial<PairedMachine>): PairedMachine => ({
  nodeId: "node_01hidden", label: "Studio", endpoint: "http://10.0.0.7:8765", fingerprint: "ABCD EFGH IJKL MNOP",
  comparison: "0123 4567 8901 2345 6789",
  pairedAt: "2026-09-16T10:00:00.000Z", trustedAt: "2026-09-16T10:05:00.000Z", revokedAt: null, ...more,
});

function draw(more: Partial<PairedMachinesViewProps> & { peers?: PairedMachine[]; endpoint?: string } = {}, locale: "vi" | "en" = "en"): string {
  const { peers = [], endpoint, ...props } = more;
  const t = (key: MessageKey) => CATALOGS[locale][key];
  const nothing = () => undefined;
  const element = createElement(PairedMachinesView, {
    reading: { kind: "known", list: { self: { nodeId: "node_01self", label: "Desk", fingerprint: "WXYZ 1234 5678 9012", ...(endpoint === undefined ? {} : { endpoint }) }, peers } },
    code: undefined, busy: false, outcome: undefined, onMake: nothing, onCopy: nothing, onJoin: nothing, onConfirm: nothing, onEnd: nothing,
    withdrawn: undefined, projectsFor: () => Promise.resolve([]), pickFolder: undefined, onAllow: () => Promise.resolve(true), onAgain: nothing, onWithdraw: nothing, ...props,
  });
  return renderToStaticMarkup(createElement(LocaleProvider, { value: { locale, setLocale: nothing, t }, children: element }));
}

describe("the person's other computers", () => {
  it.each(["vi", "en"] as const)("are called by name or address and never by the software's id, in %s", (locale) => {
    const html = draw({ peers: [machine({}), machine({ nodeId: "node_02hidden", label: null })] }, locale);
    expect(html).toContain("Studio");
    expect(html).toContain("10.0.0.7:8765");
    expect(html).not.toMatch(/node_0|2026-09-16T/u);
    // Nothing the person reads speaks of nodes or peers.
    expect(html.replace(/<[^>]*>/gu, " ")).not.toMatch(/\b(node|peer|endpoint)s?\b/iu);
  });

  it("ask for the number on the two screens to be compared before one is trusted, and only then", () => {
    const waiting = draw({ peers: [machine({ trustedAt: null })] });
    expect(waiting).toContain('data-machine-state="waiting"');
    expect(waiting).toContain("0123 4567 8901 2345 6789");
    expect(waiting).toContain("The numbers match, trust Studio");
    // One thing to compare, not two: the fingerprints would match even when something was changed on the way.
    expect(waiting).not.toMatch(/ABCD EFGH|WXYZ 1234/u);

    const trusted = draw({ peers: [machine({})] });
    expect(trusted).not.toContain('data-machine-confirm="true"');
    expect(trusted).not.toContain("0123 4567");
    expect(trusted).toContain("Stop pairing with Studio");
  });

  it("are told apart when they run a version that shows no number, and never said to match", () => {
    const html = draw({ peers: [machine({ trustedAt: null, comparison: null })] });
    expect(html).toContain('data-machine-state="uncompared"');
    expect(html).toContain("runs an older version of Clark that shows no number");
    expect(html).toContain("ABCD EFGH IJKL MNOP");
    expect(html).toContain("WXYZ 1234 5678 9012");
    expect(html).toContain("Trust Studio without comparing");
    expect(html).not.toMatch(/match/u);
  });

  it("drop what was said about one once it is no longer paired", () => {
    const outcome = { tone: "done", key: "machines.confirmed", name: "Studio", about: "node_01hidden" } as const;
    expect(draw({ outcome, peers: [machine({})] })).toContain("Studio is trusted");
    const gone = draw({ outcome, peers: [machine({ revokedAt: "2026-09-16T11:00:00.000Z" })] });
    expect(gone).toContain("data-machines-none");
    expect(gone).not.toContain("Studio");
  });

  it.each(["vi", "en"] as const)("come with a warning when what they send can be read on the network, in %s", (locale) => {
    const html = draw({ endpoint: "http://10.0.0.5:8765", peers: [machine({})] }, locale);
    expect(html.match(/data-machine-plain/gu)).toHaveLength(2);
    expect(draw({ endpoint: "https://desk.example.test", peers: [machine({ endpoint: "https://studio.example.test" })] }, locale)).not.toContain("data-machine-plain");
    for (const own of ["http://127.0.0.1:8765", "http://localhost:8765", "http://[::1]:8765", "https://10.0.0.5", "", "10.0.0.5"]) {
      expect(isPlainAddress(own), own).toBe(false);
    }
    // A name that only begins like this computer's own is somewhere else.
    for (const elsewhere of ["http://10.0.0.5", "http://localhost.example.test", "http://127.example.test"]) expect(isPlainAddress(elsewhere), elsewhere).toBe(true);
  });

  it.each([
    ["vi", "Chưa được chạy việc trên máy này", "“Cho Studio chạy việc trong thư mục", "/home/a/Ảnh, /home/a/Báo cáo (chỉ đọc)", "“Đừng cho Studio chạy việc ở đây nữa”"],
    ["en", "may not run work on this computer yet", "“Let Studio run work in the folder", "/home/a/Ảnh, /home/a/Báo cáo (read only)", "“Stop letting Studio run work here”"],
  ] as const)("say what they may run here and how to change it, in %s", (locale, notYet, howTo, places, howToEnd) => {
    const none = draw({ peers: [machine({ worksHere: null })] }, locale);
    expect(none).toContain('data-machine-works="no"');
    for (const words of [notYet, howTo]) expect(none).toContain(words);

    const allowed = { places: [{ name: "/home/a/Ảnh", readOnly: false }, { name: "/home/a/Báo cáo", readOnly: true }], until: "2027-09-16T10:00:00.000Z" };
    const some = draw({ peers: [machine({ worksHere: allowed })] }, locale);
    expect(some).toContain('data-machine-works="yes"');
    for (const words of [places, howToEnd]) expect(some).toContain(words);
    expect(some).not.toContain("2027-09-16T");

    // One nobody has confirmed may run nothing, and an older Clark does not say.
    expect(draw({ peers: [machine({ trustedAt: null, worksHere: null }), machine({ nodeId: "node_02", label: "Old" })] }, locale)).not.toContain("data-machine-works");
  });

  it.each(["vi", "en"] as const)("are let in and kept out with a button beside that sentence, each named for its computer, in %s", (locale) => {
    const named = (key: MessageKey) => CATALOGS[locale][key].replace("{name}", "Studio");
    const none = draw({ peers: [machine({ worksHere: null })] }, locale);
    expect(none).toContain(named("machines.allowNamed"));
    expect(none).not.toMatch(/data-machine-(?:withdraw|again)=/u);

    const allowed = { places: [{ name: "/home/a/Ảnh", readOnly: false }], until: "2027-09-16T10:00:00.000Z" };
    const some = draw({ peers: [machine({ worksHere: allowed })] }, locale);
    for (const key of ["machines.allowMoreNamed", "machines.withdrawNamed"] as const) expect(some).toContain(named(key));

    // Taking it back is undone with one press, on the computer it was taken from and no other.
    const taken = draw({ withdrawn: "node_01hidden", peers: [machine({ worksHere: null }), machine({ nodeId: "node_02", label: "Laptop", worksHere: null })] }, locale);
    expect(taken.match(/data-machine-again=/gu)).toHaveLength(1);
    expect(taken).toContain(named("machines.againNamed"));

    // Nothing to press on one that waits to be confirmed, or where Clark is too old to say what it may do.
    expect(draw({ peers: [machine({ trustedAt: null, worksHere: null }), machine({ nodeId: "node_02" })] }, locale)).not.toContain("data-machine-allow=");
  });

  it("say what became of their work when they are kept out, and only when there was some", () => {
    const said = (work: { stopped: number; going: number }) => draw({ outcome: { tone: "done", key: "machines.withdrawn", name: "Studio", work } });
    expect(said({ stopped: 2, going: 1 })).toContain("Studio may no longer run work here. Not started yet, now cancelled: 2. Under way, going on until it ends or you stop it: 1.");
    expect(said({ stopped: 0, going: 0 })).toContain("Studio may no longer run work here.<");
  });

  it("leave the list once the pairing ended", () => {
    const html = draw({ peers: [machine({ revokedAt: "2026-09-17T10:00:00.000Z" })] });
    expect(html).not.toContain("Studio");
    expect(html).toContain("No computer is paired yet.");
  });

  it("are asked for an address only when this computer cannot tell how it is reached", () => {
    expect(draw()).toContain("data-machine-address");
    expect(draw({ endpoint: "https://desk.example.test" })).not.toContain("data-machine-address");
  });

  it("show a code only after one was made", () => {
    expect(draw()).not.toContain("data-machine-code");
    expect(draw({ code: "clark-pair-abc" })).toContain("clark-pair-abc");
  });

  it("say why an introduction was refused in the person's words, whatever the refusal is", () => {
    expect(CATALOGS.vi[refusalKey(new GatewayError(409, "INVITE_EXPIRED", "that code has run out"))]).toContain("hết hạn");
    for (const cause of [new GatewayError(500, "SOMETHING_NEW", "x"), new TypeError("Failed to fetch")]) {
      expect(refusalKey(cause)).toBe("machines.refused.other");
    }
  });

  it("have a name even when their address does not read as one", () => {
    expect(machineName({ label: null, endpoint: "somewhere" })).toBe("somewhere");
  });
});
