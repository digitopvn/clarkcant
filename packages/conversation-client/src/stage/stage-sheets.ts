/**
 * The stage's two style sheets: its layout rules, installed once and inert unless the page is marked as the stage, and
 * its palette, redrawn from the drawn appearance while the stage is shown.
 */
import { stageStylesheet } from "@clarkcant/design-tokens";

import { readAppearanceSnapshot, subscribeToAppearanceSnapshot } from "../appearance.ts";
import { EDITOR_WINDOW_CSS } from "./editor-window-styles.ts";
import { STAGE_CSS } from "./stage-styles.ts";

/** A sheet of our own: constructed where the engine allows it, since the desktop's policy refuses a script-made `<style>`. */
export function createSheet(): (css: string) => void {
  if (typeof CSSStyleSheet === "function" && "adoptedStyleSheets" in document) {
    const sheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return (css) => sheet.replaceSync(css);
  }
  const element = document.createElement("style");
  element.dataset.clarkcant = "stage";
  document.head.append(element);
  return (css) => {
    element.textContent = css;
  };
}

let writeLayout: ((css: string) => void) | undefined;
let writePalette: ((css: string) => void) | undefined;

export function installStageLayout(): void {
  if (writeLayout !== undefined) return;
  writeLayout = createSheet();
  writeLayout(STAGE_CSS + EDITOR_WINDOW_CSS);
}

function drawPalette(codeFontChosen: boolean): void {
  const drawn = readAppearanceSnapshot();
  if (drawn === undefined) return;
  writePalette ??= createSheet();
  writePalette(
    stageStylesheet({
      themeRef: drawn.themeRef,
      scheme: drawn.scheme,
      color: drawn.tokens.color,
      mono: drawn.tokens.identity.typography.mono,
      monoChosen: codeFontChosen,
    }),
  );
}

/**
 * Keep the stage palette in step with the drawn appearance until the returned function is called.
 *
 * `codeFontChosen` is asked again after each change, because choosing a code face is one of the changes that redraws.
 */
export function followStagePalette(codeFontChosen: () => Promise<boolean>): () => void {
  let chosen = false;
  let following = true;
  const redraw = (): void => {
    drawPalette(chosen);
    void codeFontChosen()
      .then((next) => {
        if (!following || next === chosen) return;
        chosen = next;
        drawPalette(chosen);
      })
      .catch(() => {
        // A node that cannot answer leaves the palette as drawn; the next change asks again.
      });
  };
  redraw();
  const stop = subscribeToAppearanceSnapshot(redraw);
  return () => {
    following = false;
    stop();
    writePalette?.("");
  };
}
