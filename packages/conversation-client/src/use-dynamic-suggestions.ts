import { useEffect, useLayoutEffect, useState } from "react";

import type { GatewayClient } from "./api.ts";
import { fetchSuggestions, suggestedConversationId } from "./suggestions.ts";
import type { Suggestion } from "@clarkcant/contracts";

/**
 * What the node suggests, which is nothing until it answers and nothing if it cannot.
 *
 * Empty is the ordinary state rather than a failure: the four written chips are the fallback and
 * are drawn whenever this is empty, so a node that is slow, old or unreachable costs the person a
 * suggestion list and never the screen.
 */
export function useDynamicSuggestions(
  client: GatewayClient,
  shown: boolean,
  canSwitch: boolean,
  onOpenConversation: ((id: string) => void) | undefined,
) {
  const [items, setItems] = useState<Suggestion[]>([]);
  const [opening, setOpening] = useState<Suggestion>();
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (!shown) return;
    setUnavailable(false);
    let cancelled = false;
    void fetchSuggestions(client).then((items) => {
      if (!cancelled) setItems(items);
    });
    return () => {
      cancelled = true;
    };
  }, [client, shown]);

  // A host switch remounts the composer. Cancel even a pending check if the person starts typing,
  // attaches a file, leaves the hero or switches conversations while the node is answering.
  useLayoutEffect(() => {
    if (opening === undefined) return;
    if (!shown || !canSwitch) {
      setOpening(undefined);
      return;
    }
    let cancelled = false;
    void fetchSuggestions(client).then((current) => {
      if (cancelled) return;
      setOpening(undefined);
      const id = suggestedConversationId(opening, current);
      if (id === undefined || onOpenConversation === undefined) {
        setUnavailable(true);
        return;
      }
      onOpenConversation(id);
    });
    return () => {
      cancelled = true;
    };
  }, [client, shown, canSwitch, opening, onOpenConversation]);

  const openConversation = (offer: Suggestion): void => {
    if (!shown || !canSwitch || opening !== undefined) return;
    if (suggestedConversationId(offer, items) === undefined || onOpenConversation === undefined) {
      setUnavailable(true);
      return;
    }
    setUnavailable(false);
    setOpening(offer);
  };
  return { items, openConversation, checking: opening !== undefined, blocked: !canSwitch, unavailable };
}
