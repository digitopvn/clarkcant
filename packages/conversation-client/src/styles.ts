/**
 * Component stylesheet.
 *
 * One string rather than a CSS file so a host can inject it without a bundler plugin, and
 * so the desktop shell and the web client cannot drift into two different looks. Every
 * colour and duration is a token variable, which means the WCAG audit in
 * `@clarkcant/design-tokens` is auditing the values this sheet actually uses.
 *
 * The rules themselves live in `./styles/*.ts`, one module per feature area, because a single
 * 1600-line string was one file nobody could scan for the rule they needed. Each module wraps
 * its rules in a CSS `@layer` of the same name; the `@layer` statement below declares those
 * layers in the exact order the original single string had them in, so splitting the string
 * changes nothing about which rule wins a cascade tie — the concatenation order below is
 * cosmetic, the layer order is what is authoritative.
 */
import { BASE_CSS, REGISTERED_PROPERTIES_CSS } from "./styles/base.ts";
import { TIMELINE_CSS } from "./styles/timeline.ts";
import { CARDS_CSS } from "./styles/cards.ts";
import { COMPOSER_CSS } from "./styles/composer.ts";
import { VOICE_CSS } from "./styles/voice.ts";
import { PANELS_CSS } from "./styles/panels.ts";
import { THEME_LAB_CSS } from "./styles/theme-lab.ts";
import { COMPOSITION_CSS } from "./styles/composition.ts";
import { DESKTOP_CONTEXT_CSS } from "./styles/desktop-context.ts";
import { MEMORY_CSS } from "./styles/memory.ts";
import { WEB_ACCESS_CSS } from "./styles/web-access.ts";
import { CANVAS_CSS } from "./styles/canvas.ts";
import { LENS_CSS } from "./styles/lens.ts";
import { TURN_MARKS_CSS } from "./styles/turn-marks.ts";
import { SAVED_TOOLS_CSS } from "./styles/saved-tools.ts";
import { SCREENS_CSS } from "./styles/screens.ts";
import { ORB_AURA_CSS } from "./styles/orb-aura.ts";
import { ARTIFACT_LIBRARY_CSS } from "./styles/artifact-library.ts";
import { AGENT_VIEW_CSS } from "./styles/agent-view.ts";

export const APP_CSS = `
@layer base, timeline, cards, composer, voice, panels;
${REGISTERED_PROPERTIES_CSS}${BASE_CSS}${TIMELINE_CSS}${CARDS_CSS}${COMPOSER_CSS}${VOICE_CSS}${PANELS_CSS}${DESKTOP_CONTEXT_CSS}${MEMORY_CSS}${COMPOSITION_CSS}${THEME_LAB_CSS}${WEB_ACCESS_CSS}${SAVED_TOOLS_CSS}${CANVAS_CSS}${TURN_MARKS_CSS}${LENS_CSS}${SCREENS_CSS}${ORB_AURA_CSS}${ARTIFACT_LIBRARY_CSS}${AGENT_VIEW_CSS}
`;
