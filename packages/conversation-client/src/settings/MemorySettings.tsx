import type { ReactElement } from "react";

import type { GatewayClient } from "../api.ts";
import type { PreferencesHandle } from "./controls/use-preferences.ts";
import { MemoryCopySection } from "./MemoryCopySection.tsx";
import { MemoryLearningSection } from "./MemoryLearningSection.tsx";
import { MemoryNamesSection } from "./MemoryNamesSection.tsx";
import { MemoryNotesSection } from "./MemoryNotesSection.tsx";
import { useMemoryTab } from "./memory-tab.tsx";

/**
 * What this node remembers, and everything the owner can do about it.
 *
 * Loaded when the tab is opened rather than when Settings is: reading what is remembered is a request, and a settings
 * dialog should not spend one on a screen nobody asked for. Each section reads and fails on its own, so a check that
 * cannot be shown never hides the way to delete a note.
 */
export function MemorySettings({ client, prefs }: { client: GatewayClient; prefs: PreferencesHandle }): ReactElement {
  const tab = useMemoryTab(client);
  // Until the node has said it can do more than list and delete, nothing else is offered.
  const more = tab.learning.state === "ready" || tab.learning.state === "failed";
  return (
    <>
      <MemoryLearningSection client={client} prefs={prefs} tab={tab} />
      <MemoryNotesSection client={client} tab={tab} editable={more} />
      {more && <MemoryNamesSection client={client} tab={tab} />}
      {more && <MemoryCopySection client={client} tab={tab} />}
    </>
  );
}
