import { useCallback, useEffect, useState } from "react";

import type { DesktopContextStatus } from "@clarkcant/contracts";

import { desktopContextClient, type ContextRefusal, type DesktopContextClient } from "./desktop-context.ts";
import type { LocaleChoice } from "./i18n/locale.ts";

export interface DesktopContextHandle {
  /** Missing in a browser and in an older shell. */
  client: DesktopContextClient | undefined;
  /** What the shell last said. Missing until it has answered. */
  status: DesktopContextStatus | undefined;
  /** Why there is no status, when the shell answered something this client cannot read. */
  problem: ContextRefusal | undefined;
  /** Take the status that came with an answer, which is newer than the one held. */
  accept: (status: DesktopContextStatus) => void;
}

/**
 * The desktop's status, kept as the shell reports it.
 *
 * Asked once, and again when the language changes: the status call is also what tells the main process which language its
 * dialogs are in. After that the shell says when something changed, so nothing here runs on a timer. The language is
 * passed in because the conversation asks for this above the provider its children read theirs from.
 */
export function useDesktopContext(locale: LocaleChoice): DesktopContextHandle {
  const [client] = useState(() => desktopContextClient());
  const [status, setStatus] = useState<DesktopContextStatus | undefined>(undefined);
  const [problem, setProblem] = useState<ContextRefusal | undefined>(undefined);
  const accept = useCallback((next: DesktopContextStatus) => {
    setStatus(next);
    setProblem(undefined);
  }, []);

  useEffect(() => client?.onChanged(accept), [client, accept]);
  useEffect(() => {
    let live = true;
    void client?.status(locale).then((answer) => {
      if (!live) return;
      if (answer.ok) accept(answer.status);
      else setProblem(answer);
    });
    return () => {
      live = false;
    };
  }, [client, locale, accept]);

  return { client, status, problem, accept };
}
