import type { SavedToolOffer, SavedToolOffers, SavedToolSummary } from "@clarkcant/contracts";
import { useCallback, useEffect, useState, type ReactElement } from "react";

import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import type { SavedToolsApi } from "./saved-tools-api.ts";
import { ToolButton } from "./ToolButton.tsx";
import { NEED_TEXT } from "./ToolInputs.tsx";
import { ToolAsWords } from "./ToolAsWords.tsx";
import { offersToShow } from "./tools-to-show.ts";
import { useSavedToolWork } from "./use-saved-tool-work.ts";

/**
 * The tools installed packages carry and the person has not added.
 *
 * Each is described from the file before anything is kept, and only the person's own press adds it. What is added is
 * theirs, so it then stands in the list above with the others.
 */
export function PackageTools({ api, query, onAdded }: {
  api: SavedToolsApi;
  query: string;
  onAdded: (tool: SavedToolSummary) => void;
}): ReactElement | null {
  const t = useT();
  const reading = useSavedToolWork(t);
  const adding = useSavedToolWork(t);
  const [found, setFound] = useState<SavedToolOffers>();
  const [pressed, setPressed] = useState<string>();

  const read = reading.run;
  const load = useCallback(async (): Promise<void> => {
    const answer = await read(() => api.offers());
    if (answer !== undefined) setFound(answer);
  }, [api, read]);
  useEffect(() => { void load(); }, [load]);

  const add = async (offer: SavedToolOffer): Promise<void> => {
    if (adding.busy) return;
    setPressed(keyOf(offer));
    const { packageId, facetId, digest } = offer;
    let refused = false;
    const tool = await adding.run(() => api.addOffer({ packageId, facetId, digest }), () => {
      refused = true;
      return false;
    });
    if (tool !== undefined) onAdded(tool);
    // What the packages hold is not what was shown: read it again, under the sentence that says nothing was added.
    else if (refused) await load();
  };

  if (reading.error !== undefined) {
    return (
      <div className="cc-saved-tool-actions" role="alert">
        <p className="cc-field-error">{t("savedTools.offers.unread")}</p>
        <ToolButton name="retry-offers" onPress={() => void load()}>{t("savedTools.retry")}</ToolButton>
      </div>
    );
  }
  if (found === undefined) return null;
  const offers = offersToShow(found.offers, query);
  if (offers.length === 0 && found.problems.length === 0 && adding.error === undefined) return null;
  return (
    <section className="cc-saved-tool-part" data-saved-tool-offers={offers.length} aria-label={t("savedTools.offers.title")}>
      <h4>{t("savedTools.offers.title")}</h4>
      <p className="cc-panel-note">{t("savedTools.offers.note")}</p>
      {adding.error !== undefined && <p className="cc-field-error" role="alert">{adding.error}</p>}
      {offers.map((offer) => (
        <div key={keyOf(offer)} className="cc-saved-tool-found" data-saved-tool-offer={offer.facetId}>
          <h5>{offer.name}</h5>
          <span className="cc-panel-note">{fillMessage(t("savedTools.offers.from"), { name: offer.packageName })}</span>
          {offer.description !== undefined && <span>{offer.description}</span>}
          {offer.inputs.length > 0 && (
            <ul>{offer.inputs.map((input, index) => <li key={index}><strong>{input.label}</strong>: {input.fields.join(", ")}</li>)}</ul>
          )}
          <p className="cc-panel-note">
            {offer.needs.length === 0 ? t("savedTools.needs.none")
              : fillMessage(t("savedTools.import.needs"), { needs: offer.needs.map((need) => t(NEED_TEXT[need])).join(", ") })}
          </p>
          {offer.state !== "ready" && <p role="note">{t(`savedTools.state.${offer.state}`)}</p>}
          <ToolAsWords text={offer.textFallback} />
          <ToolButton
            name="add-offer"
            label={fillMessage(t("savedTools.offers.addNamed"), { name: offer.name })}
            blocked={adding.busy}
            onPress={() => void add(offer)}
          >
            {t(adding.busy && pressed === keyOf(offer) ? "savedTools.working" : "savedTools.offers.add")}
          </ToolButton>
        </div>
      ))}
      {found.problems.map((problem) => (
        <p key={`${problem.packageId}:${problem.facetId}`} className="cc-panel-note" role="note" data-saved-tool-offer-problem={problem.facetId}>
          {fillMessage(t(problem.reason === "newer-format" ? "savedTools.offers.problemNewer" : "savedTools.offers.problem"), { name: problem.packageName })}
        </p>
      ))}
    </section>
  );
}

const keyOf = (offer: SavedToolOffer): string => `${offer.packageId}:${offer.facetId}`;
