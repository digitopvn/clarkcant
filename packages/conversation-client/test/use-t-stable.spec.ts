import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { useT } from "../src/i18n/locale-context.tsx";

/**
 * The detached widget window has no `LocaleProvider`, and its frame read lists `t` among its dependencies: a new
 * translator on every render read the frame again after every render until the host refused the reads.
 */
describe("the translator without a provider", () => {
  it("is the same function on every render", () => {
    const seen: unknown[] = [];
    const Probe = () => {
      const t = useT();
      seen.push(t);
      return createElement("p", null, t("widgets.surface.pin"));
    };

    renderToStaticMarkup(createElement(Probe));
    renderToStaticMarkup(createElement(Probe));

    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(seen[0]);
  });
});
