import type { ReactElement } from "react";

import { useT } from "../../i18n/locale-context.tsx";

/**
 * What a section with its own Save button says while it holds a change the node does not have.
 *
 * Every other control in Settings applies as it is changed, so a section that does not must say so where the change was
 * made: closing Settings with an edit still here discards it.
 */
export function UnsavedNote({ unsaved }: { unsaved: boolean }): ReactElement | null {
  const t = useT();
  return unsaved ? (
    <p className="cc-panel-note" role="status" data-unsaved="true">
      {t("settings.common.unsaved")}
    </p>
  ) : null;
}
