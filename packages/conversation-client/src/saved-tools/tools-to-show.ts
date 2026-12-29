import { foldTableText, type SavedToolChoice, type SavedToolOffer, type SavedToolSummary } from "@clarkcant/contracts";

/**
 * The saved tools the list shows: those that fit the words being asked about, or those that hold every word typed in the
 * search box, whatever order they are in and with or without their accents. Typing looks through all of them, so a person
 * who meant none of the offered tools finds the right one from the same place.
 */
export function toolsToShow(tools: readonly SavedToolSummary[], query: string, choice: SavedToolChoice | undefined): readonly SavedToolSummary[] {
  const words = foldTableText(query).split(/\s+/u).filter((word) => word !== "");
  if (words.length > 0) {
    return tools.filter((tool) => {
      const text = foldTableText([tool.name, tool.description ?? "", tool.variantOf?.name ?? ""].join(" "));
      return words.every((word) => text.includes(word));
    });
  }
  if (choice === undefined) return tools;
  const offered = new Set(choice.tools.map((tool) => tool.savedToolId));
  return tools.filter((tool) => offered.has(tool.toolId));
}

/** The package tools that hold every word typed in the search box, the same way the person's own tools are matched. */
export function offersToShow(offers: readonly SavedToolOffer[], query: string): readonly SavedToolOffer[] {
  const words = foldTableText(query).split(/\s+/u).filter((word) => word !== "");
  return offers.filter((offer) => {
    const text = foldTableText([offer.name, offer.description ?? "", offer.packageName].join(" "));
    return words.every((word) => text.includes(word));
  });
}
