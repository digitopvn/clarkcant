import { type ReactElement, useEffect, useState } from "react";

import type { GatewayClient } from "./api.ts";
import { useT } from "./i18n/locale-context.tsx";

interface ToolRow {
  name: string;
  label: string;
  description: string;
}

interface ToolLists {
  self: ToolRow[];
}

/** What this node can do. The answering engine's own file and shell tools are turned off, so there is one list. */
export function ToolLists({ client }: { client: GatewayClient }): ReactElement {
  const t = useT();
  const [lists, setLists] = useState<ToolLists | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    client
      .tools()
      .then((loaded) => {
        if (!cancelled) setLists(loaded as ToolLists);
      })
      .catch(() => {
        if (!cancelled) setProblem(t("widgets.toolLists.readFailed"));
      });
    return () => {
      cancelled = true;
    };
  }, [client, t]);

  if (problem !== undefined) return <p className="cc-panel-note">{problem}</p>;
  if (lists === undefined) return <p className="cc-panel-note">{t("widgets.toolLists.loading")}</p>;

  // Each tool by what it does in the reader's language, so the list reads as a list of abilities. Its name in the program,
  // for matching it to a log, and what the model is told about it, written for the model and in its language, are one
  // click away.
  const section = (list: "node", title: string, rows: ToolRow[], empty: string): ReactElement => (
    <>
      <h4 className="cc-tool-list-heading">{title}</h4>
      {rows.length === 0 ? (
        <p className="cc-panel-note">{empty}</p>
      ) : (
        <ul className="cc-tool-list" data-tool-list={list}>
          {rows.map((row) => (
            <li key={row.name}>
              <span className="cc-tool-list-label">{row.label === "" ? row.name : row.label}</span>
              <details className="cc-tool-why">
                <summary>{t("widgets.toolLists.modelNote")}</summary>
                <code>{row.name}</code>
                {row.description !== "" && <p className="cc-panel-note">{row.description}</p>}
              </details>
            </li>
          ))}
        </ul>
      )}
    </>
  );

  return (
    <>
      {section("node", t("widgets.toolLists.nodeToolsTitle"), lists.self, t("widgets.toolLists.nodeToolsEmpty"))}
    </>
  );
}
