import type { ReactElement } from "react";

import { useT } from "../i18n/locale-context.tsx";

/** A tool as plain words, for a reader who wants them and for a node that cannot draw it. */
export function ToolAsWords({ text, open = false }: { text: string; open?: boolean }): ReactElement {
  const t = useT();
  return (
    <details className="cc-saved-tool-more" open={open} data-saved-tool-words="true">
      <summary>{t("savedTools.tool.asWords")}</summary>
      <p className="cc-saved-tool-text">{text}</p>
    </details>
  );
}
