import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CATALOGS } from "../src/i18n/messages.ts";
import { PackageSignalSources } from "../src/settings/ExtensionsSettings.tsx";

/** What package details say about its event sources: where to deliver, and whether anything is accepted yet. */

const source = {
  id: "monitor",
  path: "/signals/package/com.example.alerts/monitor",
  topics: ["package.com.example.alerts.monitor.alert_raised"],
  ready: false,
};

describe("a package's event sources", () => {
  it("names the delivery path and events, and says nothing is accepted without a secret", () => {
    const markup = renderToStaticMarkup(createElement(PackageSignalSources, { sources: [source] }));
    expect(markup).toContain(`POST ${source.path}`);
    expect(markup).toContain(source.topics[0]);
    expect(markup).toContain(CATALOGS.vi["settings.extensions.signalSources.needsSecret"]);
    expect(markup).not.toContain(CATALOGS.vi["settings.extensions.signalSources.ready"]);
  });

  it("says events are accepted once the secret is saved", () => {
    const markup = renderToStaticMarkup(createElement(PackageSignalSources, { sources: [{ ...source, ready: true }] }));
    expect(markup).toContain(CATALOGS.vi["settings.extensions.signalSources.ready"]);
  });
});
