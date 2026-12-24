import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { OrbAura, type OrbAuraState } from "../src/orb-aura.tsx";

/** What is drawn around the Orb: a figure per state, decoration only, and one satellite per piece of running work. */

const running = [
  { id: "one", color: "rgb(1 2 3)" },
  { id: "two", color: "rgb(4 5 6)" },
  { id: "three", color: "rgb(7 8 9)" },
  { id: "four", color: "rgb(10 11 12)" },
];

function draw(state: OrbAuraState, satellites = running): string {
  return renderToStaticMarkup(createElement(OrbAura, { state, satellites, children: createElement("canvas") }));
}

const count = (html: string, className: string): number => html.split(`class="${className}"`).length - 1;

describe("the aura around the Orb", () => {
  it("publishes its state and keeps the Orb it surrounds", () => {
    for (const state of ["idle", "listening", "working", "speaking", "muted", "off"] as const) {
      const html = draw(state);
      expect(html).toContain(`data-orb-aura="${state}"`);
      expect(html).toContain("<canvas>");
      // Every decoration sits in a layer a screen reader skips; the surface says the state in words.
      expect(html.match(/data-orb-aura-layer="[a-z]+" aria-hidden="true"/g)?.length ?? 0).toBe(html.split("data-orb-aura-layer=").length - 1);
    }
  });

  it("shows one satellite for each piece of running work, whatever else the Orb is doing", () => {
    const html = draw("working");
    expect(count(html, "cc-orb-aura-satellite")).toBe(running.length);
    for (const satellite of running) expect(html).toContain(satellite.color);
    expect(count(draw("working", []), "cc-orb-aura-satellite")).toBe(0);
    for (const state of ["idle", "listening", "speaking", "muted"] as const) {
      expect(count(draw(state), "cc-orb-aura-satellite"), state).toBe(running.length);
    }
    // While the node cannot be reached, what runs there is not known.
    expect(count(draw("off"), "cc-orb-aura-satellite")).toBe(0);
  });

  it("draws each state's own figure", () => {
    expect(count(draw("listening"), "cc-orb-aura-ripple")).toBe(3);
    expect(count(draw("speaking"), "cc-orb-aura-bar")).toBe(32);
    expect(count(draw("muted"), "cc-orb-aura-badge")).toBe(1);
    expect(count(draw("off"), "cc-orb-aura-veil")).toBe(1);
    expect(count(draw("off"), "cc-orb-aura-glow")).toBe(0);
    for (const figure of ["cc-orb-aura-ripple", "cc-orb-aura-bar", "cc-orb-aura-badge", "cc-orb-aura-veil"]) {
      expect(count(draw("idle"), figure), figure).toBe(0);
    }
  });
});
