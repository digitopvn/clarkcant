import { describe, expect, it } from "vitest";

import { BUILTIN_CLARK_THEME_REF, COLOR_TOKEN_NAMES, RESOLVED_COLOR_SCHEMES, checkThemeDocument } from "@clarkcant/contracts";

import { themeDrawProblem } from "../src/appearance.ts";
import { AA_NORMAL_TEXT, auditColors, contrastRatio } from "../src/contrast.ts";
import { STAGE_SURFACES, STAGE_THEME, stageColors, stageStylesheet } from "../src/stage.ts";
import { CLARK_SCHEMES, type ColorTokens } from "../src/tokens.ts";

const palette = (scheme: (typeof RESOLVED_COLOR_SCHEMES)[number]): ColorTokens =>
  ({ ...CLARK_SCHEMES[scheme], ...STAGE_THEME.colors?.[scheme] }) as ColorTokens;

/** `over` composited onto the opaque `under`, for the translucent surfaces text is drawn on. */
function composite(over: string, under: string): string {
  const match = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(over);
  if (match === null) throw new Error(`${over} is not an rgba colour`);
  const alpha = Number(match[4]);
  const channels = [1, 3, 5].map((at, index) => {
    const base = Number.parseInt(under.slice(at, at + 2), 16);
    return Math.round(base + (Number(match[index + 1]) - base) * alpha).toString(16).padStart(2, "0");
  });
  return `#${channels.join("")}`;
}

describe("the stage theme pair", () => {
  it("is a theme this build can draw, passing the audits any theme is held to", () => {
    expect(checkThemeDocument(STAGE_THEME).ok).toBe(true);
    expect(themeDrawProblem(STAGE_THEME)).toBeUndefined();
    for (const scheme of RESOLVED_COLOR_SCHEMES) expect(auditColors(scheme, palette(scheme)).failures).toEqual([]);
  });

  it("keeps text readable on the translucent surfaces the stage draws", () => {
    for (const scheme of RESOLVED_COLOR_SCHEMES) {
      const colors = palette(scheme);
      const surfaces = STAGE_SURFACES[scheme];
      // The Stop button's label on its fill, over the command bar.
      expect(contrastRatio(colors.danger, composite(surfaces.dangerFill, colors.card))).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
      // Chips, over the stage and over a card.
      for (const under of [colors.canvas, colors.card]) {
        expect(contrastRatio(colors.textMuted, composite(surfaces.chip, under))).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
      }
      expect(contrastRatio(surfaces.onPrimary, surfaces.primary)).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
    }
  });

  it("replaces Clark's values only, so a personal accent stays", () => {
    const drawn = { ...CLARK_SCHEMES.dark, accent: "#FFD27A", onAccent: "#000000" };
    const colors = stageColors("dark", drawn);
    expect(colors?.accent).toBe("#FFD27A");
    expect(colors?.onAccent).toBe("#000000");
    expect(colors?.canvas).toBe(STAGE_THEME.colors?.dark?.canvas);
  });

  it("keeps the drawn palette whole when the mix would not be readable", () => {
    expect(stageColors("light", { ...CLARK_SCHEMES.light, accent: "#C9C9C9" })).toBeUndefined();
    expect(stageStylesheet({ ...drawnClark("light"), color: { ...CLARK_SCHEMES.light, accent: "#C9C9C9" } })).not.toContain("--cc-canvas:");
  });

  const drawnClark = (scheme: (typeof RESOLVED_COLOR_SCHEMES)[number]) => ({
    themeRef: BUILTIN_CLARK_THEME_REF,
    scheme,
    color: CLARK_SCHEMES[scheme],
    mono: "clark",
    monoChosen: false,
  });

  it("applies to a page marked as the stage only, with JetBrains Mono for code", () => {
    for (const scheme of RESOLVED_COLOR_SCHEMES) {
      const css = stageStylesheet(drawnClark(scheme));
      expect(css).toContain(`:root[data-cc-experience="stage"][data-cc-theme="${scheme}"] {`);
      for (const line of css.split("\n").filter((entry) => entry.endsWith("{"))) expect(line).toMatch(/^:root\[data-cc-experience="stage"\]/);
      expect(css).toContain("JetBrains Mono Variable");
      expect(css).not.toContain("--cc-motion-");
      expect(css).toContain(`--cc-canvas: ${STAGE_THEME.colors?.[scheme]?.canvas ?? ""};`);
    }
  });

  it("leaves a community theme's colours and a chosen code face alone", () => {
    const community = stageStylesheet({ ...drawnClark("dark"), themeRef: "package:acme.dusk#dusk" });
    for (const name of COLOR_TOKEN_NAMES) expect(community).not.toContain(`  --cc-${name}: `);
    expect(community).toContain("--cc-stage-glow: color-mix(");
    expect(stageStylesheet({ ...drawnClark("dark"), monoChosen: true })).not.toContain("--cc-font-mono");
    expect(stageStylesheet({ ...drawnClark("dark"), mono: "typewriter" })).not.toContain("--cc-font-mono");
  });
});
