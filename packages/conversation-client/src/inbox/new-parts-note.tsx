import type { ReactElement } from "react";

import type { NewPartsView } from "@clarkcant/contracts";

import { riskLaneLabel } from "../blocks.tsx";
import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import { PackageReach } from "../package-reach.tsx";

/**
 * The parts of an installed package that turning them on would add, with the lane each runs in and what they reach, as a
 * fresh install would show them.
 */
export function NewPartsNote({ parts }: { parts: NewPartsView | undefined }): ReactElement | null {
  const t = useT();
  if (parts === undefined) return null;
  return (
    <div data-new-parts={parts.lane}>
      <span style={{ display: "block" }}>{t("inbox.newParts.heading")}</span>
      <ul style={{ margin: 0, paddingInlineStart: "1.25em", overflowWrap: "anywhere" }}>
        {parts.parts.map((part) => (
          <li key={part.id}>
            {fillMessage(t("inbox.newParts.part"), { kind: part.kind, id: part.id, lane: riskLaneLabel(t, part.lane) })}
          </li>
        ))}
      </ul>
      <PackageReach reach={parts.reach} />
    </div>
  );
}
