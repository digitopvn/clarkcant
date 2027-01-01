import type { MessageKey } from "./i18n/messages.ts";

/** How long the widget has to say it moved; the window it opens is on the same computer. */
const DETACH_WAIT_MS = 8_000;

const BUTTON = '[data-detach-widget="true"]';

/**
 * "Pop the chart out": the press on the widget's own Detach button, which is offered only to the surface holding the
 * widget and only where there is a second window to use. No sentence names which widget, so one on screen is the one
 * meant and several are the person's to pick. Reports success only once the surface says the widget moved.
 */
export async function detachShownWidget(t: (key: MessageKey) => string, root: ParentNode = document): Promise<void> {
  const buttons = root.querySelectorAll<HTMLButtonElement>(BUTTON);
  const [button] = buttons;
  if (button === undefined) throw new Error(t("intents.detach.none"));
  if (buttons.length > 1) throw new Error(t("intents.detach.several"));
  const surface = button.closest("[data-live-instance]");
  button.click();
  for (let waited = 0; waited < DETACH_WAIT_MS; waited += 100) {
    await new Promise((done) => setTimeout(done, 100));
    // The surface gives up ownership only once the other window has the widget.
    if (surface?.getAttribute("data-ownership") === "elsewhere") return;
  }
  throw new Error(t("intents.detach.failed"));
}
