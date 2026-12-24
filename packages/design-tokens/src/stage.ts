/**
 * The stage theme pair: the palette of the stage layout, in light and dark, and the few surfaces it draws that no colour
 * token names.
 *
 * It belongs to the layout rather than to the person's theme list. It is laid over the drawn appearance only while the
 * stage is shown, and only where that appearance left Clark Default's own value, so a community theme or a personal
 * accent keeps its colours and the classic layout is drawn exactly as before.
 */
import { BUILTIN_CLARK_THEME_REF, COLOR_TOKEN_NAMES, type ResolvedColorScheme, type ThemeDocument } from "@clarkcant/contracts";

import { auditColors } from "./contrast.ts";
import { COLOR_VARIABLES } from "./css.ts";
import { monoFontStack } from "./identity.ts";
import { CLARK_SCHEMES, type ColorTokens } from "./tokens.ts";

/**
 * The pair as a theme document, so it is held to the same contrast and protected-state audits as any theme.
 *
 * `border` is the design's hairline alpha composited over a card (darkened slightly in light so it still separates), for
 * the reason Clark's own border is stored opaque: an alpha value has no single contrast ratio.
 */
export const STAGE_THEME: ThemeDocument = {
  appearanceApi: { min: 2, max: 2 },
  id: "stage",
  displayName: "Stage",
  colors: {
    dark: {
      canvas: "#07080C",
      window: "#07080C",
      card: "#11131A",
      elevated: "#171A23",
      code: "#0C0E14",
      border: "#23252B",
      text: "#EEEEF3",
      textMuted: "#A9ACB8",
      textTertiary: "#8C909D",
      accent: "#C6B8FF",
      onAccent: "#140F2A",
      success: "#8CE5B0",
      danger: "#FFB2B2",
      focus: "#E3DBFF",
    },
    light: {
      canvas: "#F3F2EE",
      window: "#F3F2EE",
      card: "#FFFFFF",
      elevated: "#FFFFFF",
      code: "#F8F7F4",
      border: "#E9E9EB",
      text: "#15141B",
      textMuted: "#54566A",
      textTertiary: "#686A79",
      accent: "#5A46DF",
      onAccent: "#FFFFFF",
      success: "#1C7646",
      danger: "#A3242D",
      focus: "#3A2BA8",
    },
  },
  typography: { mono: "jetbrains" },
};

/** The stage surfaces that are not colour tokens. The names are what each one is for, not where it came from. */
export interface StageSurfaces {
  /** The light behind the Orb. */
  glow: string;
  /** The fainter light along the bottom of the stage, behind the command bar. */
  glowFloor: string;
  /** A surface one step above a card: a pill in the header, a hovered row. */
  surface: string;
  /** A stronger hairline, for the edge of a floating control. */
  lineStrong: string;
  chip: string;
  /** The primary round control (the microphone). */
  primary: string;
  onPrimary: string;
  /** Behind the Stop button. Its label is the `danger` token. */
  dangerFill: string;
  /** The ring around the primary control and a selected item. */
  highlight: string;
  shadow: string;
}

export const STAGE_SURFACES: Readonly<Record<ResolvedColorScheme, StageSurfaces>> = {
  dark: {
    glow: "rgba(142, 108, 255, 0.18)",
    glowFloor: "rgba(130, 244, 255, 0.06)",
    surface: "#171A23",
    lineStrong: "rgba(255, 255, 255, 0.15)",
    chip: "rgba(255, 255, 255, 0.055)",
    primary: "#E3DBFF",
    onPrimary: "#140F2A",
    dangerFill: "rgba(255, 90, 90, 0.13)",
    highlight: "rgba(198, 184, 255, 0.12)",
    shadow: "0 1px 0 rgba(255, 255, 255, 0.05) inset, 0 30px 60px -20px rgba(0, 0, 0, 0.7)",
  },
  light: {
    glow: "rgba(124, 92, 255, 0.13)",
    glowFloor: "rgba(80, 180, 255, 0.10)",
    surface: "#F8F7F4",
    lineStrong: "rgba(22, 20, 34, 0.17)",
    chip: "rgba(22, 20, 34, 0.045)",
    primary: "#5A46DF",
    onPrimary: "#FFFFFF",
    dangerFill: "rgba(214, 48, 58, 0.09)",
    highlight: "rgba(90, 70, 223, 0.08)",
    shadow: "0 1px 2px rgba(22, 20, 34, 0.05), 0 24px 48px -20px rgba(22, 20, 34, 0.22)",
  },
};

const SURFACE_VARIABLES: Readonly<Record<keyof StageSurfaces, string>> = {
  glow: "--cc-stage-glow",
  glowFloor: "--cc-stage-glow-floor",
  surface: "--cc-stage-surface",
  lineStrong: "--cc-stage-line-strong",
  chip: "--cc-stage-chip",
  primary: "--cc-stage-primary",
  onPrimary: "--cc-stage-on-primary",
  dangerFill: "--cc-stage-danger-fill",
  highlight: "--cc-stage-highlight",
  shadow: "--cc-stage-shadow",
};

/** The same surfaces worked out from whatever theme is drawn, for a theme that is not Clark's. */
const DERIVED_SURFACES: StageSurfaces = {
  glow: "color-mix(in oklab, var(--cc-accent) 14%, transparent)",
  glowFloor: "transparent",
  surface: "var(--cc-elevated)",
  lineStrong: "color-mix(in oklab, var(--cc-text) 16%, transparent)",
  chip: "color-mix(in oklab, var(--cc-text) 5%, transparent)",
  primary: "var(--cc-accent)",
  onPrimary: "var(--cc-on-accent)",
  dangerFill: "color-mix(in oklab, var(--cc-danger) 12%, transparent)",
  highlight: "color-mix(in oklab, var(--cc-accent) 12%, transparent)",
  shadow: "0 24px 48px -24px color-mix(in oklab, var(--cc-code) 60%, transparent)",
};

/**
 * The stage's colours over the drawn ones: the stage value wherever the drawn palette still has Clark's, the drawn value
 * wherever something else chose it. `undefined` when the mix would fail the contrast audit (a personal accent that reads on
 * Clark's surfaces but not on the stage's), so the caller keeps the drawn palette whole.
 */
export function stageColors(scheme: ResolvedColorScheme, drawn: ColorTokens): ColorTokens | undefined {
  const stage: ColorTokens = { ...CLARK_SCHEMES[scheme], ...STAGE_THEME.colors?.[scheme] } as ColorTokens;
  const merged = { ...drawn };
  for (const name of COLOR_TOKEN_NAMES) {
    if (drawn[name].toUpperCase() === CLARK_SCHEMES[scheme][name].toUpperCase()) merged[name] = stage[name];
  }
  return auditColors(scheme, merged).failures.length === 0 ? merged : undefined;
}

function block(selector: string, declarations: readonly (readonly [string, string])[]): string {
  return `${selector} {\n${declarations.map(([name, value]) => `  ${name}: ${value};`).join("\n")}\n}`;
}

function surfaceDeclarations(surfaces: StageSurfaces): [string, string][] {
  return (Object.keys(SURFACE_VARIABLES) as (keyof StageSurfaces)[]).map((key) => [SURFACE_VARIABLES[key], surfaces[key]]);
}

/**
 * The token sheet the stage adds, for the scheme that is drawn. It applies only to a page marked
 * `data-cc-experience="stage"`, and outranks the drawn theme's `:root[data-cc-theme]` block by one attribute. It sets no
 * motion token, so reduced motion keeps every duration it zeroed.
 */
export function stageStylesheet(drawn: {
  themeRef: string;
  scheme: ResolvedColorScheme;
  color: ColorTokens;
  /** The code face the drawn appearance uses; the stage's own applies only where nobody chose one. */
  mono: string;
  /** Whether the person picked a code face, even the system one. */
  monoChosen: boolean;
}): string {
  const root = ':root[data-cc-experience="stage"]';
  const sheets = [block(root, surfaceDeclarations(DERIVED_SURFACES))];
  if (drawn.themeRef !== BUILTIN_CLARK_THEME_REF) return sheets.join("\n");
  const colors = stageColors(drawn.scheme, drawn.color);
  if (colors === undefined) return sheets.join("\n");
  const declarations: [string, string][] = COLOR_TOKEN_NAMES.map((name) => [COLOR_VARIABLES[name], colors[name]]);
  if (drawn.mono === "clark" && !drawn.monoChosen) declarations.push(["--cc-font-mono", monoFontStack("jetbrains")]);
  sheets.push(block(`${root}[data-cc-theme="${drawn.scheme}"]`, [...declarations, ...surfaceDeclarations(STAGE_SURFACES[drawn.scheme])]));
  return sheets.join("\n");
}
