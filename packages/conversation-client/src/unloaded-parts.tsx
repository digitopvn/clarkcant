import type { ReactElement } from "react";

import { unloadedFacetKinds, type UnloadedFacetKind } from "@clarkcant/contracts";

import { fillMessage } from "./i18n/fill-message.ts";
import { useT } from "./i18n/locale-context.tsx";
import type { MessageKey } from "./i18n/messages.ts";

const PART_NAMES: Record<UnloadedFacetKind, MessageKey> = {
  skills: "package.notLoaded.skills",
  prompts: "package.notLoaded.prompts",
  setup: "package.notLoaded.setup",
  driver: "package.notLoaded.driver",
  voice: "package.notLoaded.voice",
};

/**
 * The parts of a package that installing it does nothing with, said on the marketplace card, the install question and
 * the installed package. `kinds` is what the wire said: a listing's facet list, or the node's list of those parts.
 */
export function UnloadedPartsNote({ kinds }: { kinds: unknown }): ReactElement | null {
  const t = useT();
  const parts = unloadedFacetKinds(Array.isArray(kinds) ? kinds : []);
  if (parts.length === 0) return null;
  return (
    <p className="cc-freshness" data-unloaded-parts={parts.join(" ")} style={{ margin: 0 }}>
      {fillMessage(t("package.notLoaded"), { parts: parts.map((part) => t(PART_NAMES[part])).join(", ") })}
    </p>
  );
}
