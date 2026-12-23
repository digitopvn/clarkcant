import type { KeyboardEvent, ReactElement } from "react";
import { useEffect, useRef } from "react";

import { useT } from "../i18n/locale-context.tsx";
import type { SavedToolsView } from "../widget-library/widget-library-state.ts";
import type { SavedToolsApi } from "./saved-tools-api.ts";
import { SavedToolsList } from "./SavedToolsList.tsx";
import { SavedToolView } from "./SavedToolView.tsx";
import { SaveToolForm } from "./SaveToolForm.tsx";
import { ToolHeading } from "./ToolHeading.tsx";
import type { OpenSavedTool } from "./use-open-saved-tool.ts";

/** The person's saved tools inside the widget library: the list, one tool, or a mini-app being saved as one. */
export function SavedToolsPanel({ api, view, query, hasConversation, onView, onOpen, onClose }: {
  api: SavedToolsApi;
  view: SavedToolsView;
  /** What is typed in the library's search box. */
  query: string;
  hasConversation: boolean;
  onView: (view: SavedToolsView) => void;
  onOpen: OpenSavedTool;
  onClose: () => void;
}): ReactElement {
  const t = useT();
  const cameFrom = useRef<string>(undefined);
  useEffect(() => { if (view.view === "tool") cameFrom.current = view.toolId; }, [view]);
  return (
    <div className="cc-saved-tools" data-saved-tools={view.view} onKeyDown={leaveFieldFirst}>
      {view.view === "list" && (
        <SavedToolsList
          api={api}
          query={query}
          choice={view.choice}
          deleted={view.deleted}
          cameFrom={cameFrom.current}
          onShowAll={() => onView({ view: "list" })}
          onOpen={(toolId, note) => onView({ view: "tool", toolId, ...(note === undefined ? {} : { note }) })}
        />
      )}
      {view.view === "tool" && (
        <SavedToolView key={view.toolId} api={api} view={view} hasConversation={hasConversation} onView={onView} onOpen={onOpen} />
      )}
      {view.view === "save" && (
        <>
          <ToolHeading>{t("savedTools.save.title")}</ToolHeading>
          <SaveToolForm
            key={view.instanceId}
            api={api}
            instanceId={view.instanceId}
            onSaved={(tool) => onView({ view: "tool", toolId: tool.toolId, note: { kind: tool.hasSample ? "savedWithSample" : "saved", name: tool.name } })}
            onCancel={onClose}
          />
        </>
      )}
    </div>
  );
}

/**
 * Escape in a box leaves the box. Only the next Escape leaves the step, so a key meant to close a list of choices cannot
 * throw away the data somebody has just pasted and matched.
 */
function leaveFieldFirst(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== "Escape" || !(event.target instanceof HTMLElement)) return;
  if (!event.target.matches("textarea, select, input:not([type=checkbox], [type=file])")) return;
  event.stopPropagation();
  event.preventDefault();
  event.currentTarget.querySelector<HTMLElement>("[data-saved-tool-heading]")?.focus();
}
