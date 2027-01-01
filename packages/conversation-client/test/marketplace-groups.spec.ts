import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { type BlockActions, MarketplaceResultsBlock } from "../src/blocks.tsx";
import { LocaleProvider } from "../src/i18n/locale-context.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import { groupListings, listingState, splitListing, type InstalledForListing } from "../src/marketplace-groups.ts";

/**
 * Search results read as packages: one row each, saying whether this node has it and whether a newer version is listed,
 * with the other versions behind it.
 */

const row = (packageId: string, version: string, sourceId = "local") => ({ packageId, version, sourceId });

const installed = (overrides: Partial<InstalledForListing> & { update?: string } = {}): InstalledForListing => ({
  packageId: "com.example.a",
  version: "1.0.0",
  listing: { listingId: "com.example.a", sourceId: "local", ...(overrides.update === undefined ? {} : { update: { version: overrides.update } }) },
  ...overrides,
});

describe("grouping search results", () => {
  it("puts every version of a package from one directory in one group, in the order listed", () => {
    const groups = groupListings([row("com.example.a", "2.0.0"), row("com.example.b", "1.0.0"), row("com.example.a", "1.0.0")]);
    expect(groups.map((group) => group.map((entry) => entry.version))).toEqual([["2.0.0", "1.0.0"], ["1.0.0"]]);
    // The same id from another directory is another package's files, so it is another row.
    expect(groupListings([row("com.example.a", "1.0.0"), row("com.example.a", "1.0.0", "other")])).toHaveLength(2);
  });

  it("says what this node has of it", () => {
    const listed = row("com.example.a", "2.0.0");
    expect(listingState(listed, [])).toEqual({ kind: "not-installed" });
    expect(listingState(listed, [installed()])).toEqual({ kind: "installed", installedVersion: "1.0.0" });
    expect(listingState(listed, [installed({ update: "2.0.0" })])).toEqual({
      kind: "updatable",
      installedVersion: "1.0.0",
      update: "2.0.0",
    });
    expect(listingState(row("com.example.a", "2.0.0", "other"), [installed()])).toEqual({
      kind: "other-source",
      installedVersion: "1.0.0",
    });
    // A package installed from a folder is recorded under its path, and listed under the id the node names.
    const fromFolder = installed({ packageId: "/home/me/a", version: "0.0.0-local" });
    expect(listingState(listed, [fromFolder])).toMatchObject({ kind: "installed" });
  });

  it("leads with the update, then the installed version, then the newest", () => {
    const group = [row("com.example.a", "3.0.0"), row("com.example.a", "2.0.0"), row("com.example.a", "1.0.0")];
    expect(splitListing(group, { kind: "not-installed" }).primary.version).toBe("3.0.0");
    expect(splitListing(group, { kind: "installed", installedVersion: "1.0.0" }).primary.version).toBe("1.0.0");
    const updatable = splitListing(group, { kind: "updatable", installedVersion: "1.0.0", update: "2.0.0" });
    expect(updatable.primary.version).toBe("2.0.0");
    expect(updatable.others.map((entry) => entry.version)).toEqual(["3.0.0", "1.0.0"]);
  });
});

describe("the search results card", () => {
  const actions: BlockActions = { onInstallPackage: () => undefined };
  const render = (results: Record<string, unknown>[]): string =>
    renderToStaticMarkup(
      createElement(LocaleProvider, {
        value: { locale: "en", setLocale: () => undefined, t: (key: MessageKey) => CATALOGS.en[key] },
        children: createElement(MarketplaceResultsBlock, { block: { directory: "fixtures", query: "a", results }, actions }),
      }),
    );

  it("draws one row per package, with the other versions folded under it", () => {
    const listing = (version: string) => ({ packageId: "com.example.a", version, sourceId: "local", digest: `sha256:${version}` });
    const html = render([listing("2.0.0"), listing("1.0.0")]);
    expect(html.match(/data-marketplace-package=/g)).toHaveLength(1);
    expect(html).toContain("Other versions (1)");
    expect(html).toContain("Install 1.0.0");
  });
});
