import type { SavedToolInput, SavedToolNeed } from "@clarkcant/contracts";
import type { ReactElement } from "react";

import { useT } from "../i18n/locale-context.tsx";
import type { MessageKey } from "../i18n/messages.ts";
import { fieldKind } from "./saved-tool-text.ts";

/** The data a tool asks for, by name, type and unit. Names only: there is no row to show. */
export function ToolInputs({ inputs }: { inputs: readonly SavedToolInput[] }): ReactElement {
  const t = useT();
  return (
    <>
      {inputs.map((input) => (
        <div key={input.inputId} className="cc-saved-tool-input" data-saved-tool-input={input.inputId}>
          <h5>{input.label}</h5>
          <ul>
            {input.fields.map((field) => (
              <li key={field.key}>
                <strong>{field.label}</strong>
                <span>
                  {fieldKind(t, field)} · {t(field.required ? "savedTools.tool.required" : "savedTools.tool.optional")}
                  {field.description === undefined || field.description === "" ? "" : ` · ${field.description}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}

export const NEED_TEXT: Readonly<Record<SavedToolNeed["kind"], MessageKey>> = {
  tasks: "savedTools.needs.tasks",
  calendar: "savedTools.needs.calendar",
  pictures: "savedTools.needs.pictures",
};
