import type { ArtifactLibraryKind } from "@clarkcant/contracts";
import { type ReactElement, useState } from "react";

import { useLocale, useT } from "../i18n/locale-context.tsx";
import type { Creation } from "./creation-progress.ts";
import { LibraryIcon } from "./library-icons.tsx";

/**
 * The card of the thing being made: what was asked for, the step the reply is on and a Cancel that stops that reply.
 * The bar shows only that work is going on; nothing says how far along it is, because nothing knows.
 */
export function LibraryCreationCard({
  creation,
  kind,
  onCancel,
}: {
  creation: Creation;
  kind: ArtifactLibraryKind | undefined;
  onCancel: () => void;
}): ReactElement {
  const t = useT();
  const locale = useLocale();
  const [stopping, setStopping] = useState(false);
  const name = kind?.names[locale] ?? "";
  const icon = kind?.icon ?? "file";

  return (
    <li>
      <div className="cc-library-card cc-library-card-making" data-library-creating={creation.kindId}>
        <span className="cc-library-preview cc-library-making-preview">
          <span className="cc-library-making-dot" aria-hidden="true" />
          <span className="cc-library-making-words" role="status">
            <strong>{stopping ? t("artifacts.making.stopping") : t("artifacts.making.title")}</strong>
            <span>{creation.step ?? t("artifacts.making.waiting")}</span>
          </span>
          <span className="cc-library-making-bar" role="progressbar" aria-label={t("artifacts.making.title")} />
        </span>
        <span className="cc-library-card-body">
          <span className="cc-library-kind-icon cc-library-kind-icon-small" data-icon={icon}>
            <LibraryIcon name={icon} size={13} />
          </span>
          <span className="cc-library-card-title">{creation.request}</span>
          <span className="cc-library-card-meta">
            {[name, creation.done === 0 ? undefined : t(creation.done === 1 ? "artifacts.making.oneStep" : "artifacts.making.steps").replace("{count}", String(creation.done))]
              .filter((part) => part !== undefined && part !== "")
              .join(" · ")}
          </span>
        </span>
        <button
          type="button"
          className="cc-action cc-library-making-cancel"
          disabled={stopping}
          aria-label={t("artifacts.making.cancelAria").replace("{kind}", () => name)}
          title={t("artifacts.making.cancelNote")}
          onClick={() => {
            setStopping(true);
            onCancel();
          }}
        >
          {t("artifacts.making.cancel")}
        </button>
      </div>
    </li>
  );
}
