/**
 * A sentence a surface offers to put in the composer. Only the draft changes: the person reads it and sends it, so the
 * surface itself asks for nothing. The event lives on the host window, which a sandboxed widget frame cannot reach.
 */
const EVENT = "clarkcant:draft-request";

export function requestDraft(sentence: string): void {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: sentence }));
}

/** Listen until the returned function is called. */
export function onDraftRequest(listener: (sentence: string) => void): () => void {
  const heard = (event: Event): void => {
    const detail = (event as CustomEvent<unknown>).detail;
    if (typeof detail === "string" && detail !== "") listener(detail);
  };
  window.addEventListener(EVENT, heard);
  return () => window.removeEventListener(EVENT, heard);
}
