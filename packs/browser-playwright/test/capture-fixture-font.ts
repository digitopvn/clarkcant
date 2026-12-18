import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

// A pinned web font with a 9px glyph advance keeps text ranges stable when Chromium
// lays out a screenshot again. Serve it from memory, including in offline pages.
const webAssets = createRequire(new URL("../../../apps/web/package.json", import.meta.url));
const fixtureFont = readFileSync(
  webAssets.resolve("@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2"),
).toString("base64");

export const captureFontScript = `<script>
  const bytes = Uint8Array.from(atob("${fixtureFont}"), c => c.charCodeAt(0));
  document.fonts.add(new FontFace("Fixture", bytes.buffer));
</script>`;

export const captureFontStyle = "font: 15px/20px Fixture, monospace; font-kerning: none; font-variant-ligatures: none; text-rendering: geometricPrecision";
