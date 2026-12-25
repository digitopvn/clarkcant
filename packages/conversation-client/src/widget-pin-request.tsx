import { type ReactElement, useCallback, useEffect, useId, useRef, useState } from "react";

import { stripBidiControls } from "@clarkcant/contracts";

import { fillMessage } from "./i18n/fill-message.ts";
import { useT } from "./i18n/locale-context.tsx";
import { watchReadingPause, windowIsAttended } from "./widget-links.tsx";

/**
 * The host's side of a widget's `host.requestPin`.
 *
 * Asking pins nothing. The host draws the question outside the frame, and only the person's press pins. The widget
 * cannot draw there, press it or learn the answer. It chooses when to ask, so Pin answers only once the question has
 * been in front of the person for a moment, and "Not now" holds for as long as the widget stands here.
 */
export function useWidgetPinHost(input: {
  instanceId: string;
  widgetTitle?: string | undefined;
  /** Already pinned where it stands: there is nothing to ask. */
  pinned: boolean;
  pin: () => Promise<void>;
}): { request: () => void; chrome: ReactElement } {
  const [asked, setAsked] = useState(false);
  const declined = useRef(false);
  const pinned = useRef(input.pinned);
  pinned.current = input.pinned;
  useEffect(() => {
    declined.current = false;
    setAsked(false);
  }, [input.instanceId]);
  useEffect(() => {
    if (input.pinned) setAsked(false);
  }, [input.pinned]);
  const request = useCallback(() => {
    if (!pinned.current && !declined.current) setAsked(true);
  }, []);
  const chrome = (
    <WidgetPinQuestion
      asked={asked && !input.pinned}
      widgetTitle={input.widgetTitle}
      pin={input.pin}
      onPinned={() => setAsked(false)}
      onNotNow={() => {
        declined.current = true;
        setAsked(false);
      }}
    />
  );
  return { request, chrome };
}

export function WidgetPinQuestion(props: {
  asked: boolean;
  widgetTitle?: string | undefined;
  pin: () => Promise<void>;
  onPinned: () => void;
  onNotNow: () => void;
}): ReactElement {
  const t = useT();
  const named = stripBidiControls(props.widgetTitle ?? "").trim();
  const title = named === "" ? t("widgets.pinRequest.title") : fillMessage(t("widgets.pinRequest.titleNamed"), { widget: named });
  return (
    <>
      {/* Always there, so what is put in it is announced without taking the keyboard from anyone. */}
      <p className="cc-sr-only" role="status">
        {props.asked ? title : ""}
      </p>
      {props.asked && <OpenPinQuestion {...props} title={title} />}
    </>
  );
}

function OpenPinQuestion({ title, pin, onPinned, onNotNow }: {
  title: string;
  pin: () => Promise<void>;
  onPinned: () => void;
  onNotNow: () => void;
}): ReactElement {
  const t = useT();
  const titleId = useId();
  const [ready, setReady] = useState(false);
  const [state, setState] = useState<"asking" | "pinning" | "failed">("asking");
  useEffect(() => watchReadingPause(setReady, windowIsAttended), []);
  return (
    <section className="cc-artifact-prompt" data-widget-pin-request="true" aria-labelledby={titleId}>
      <p className="cc-artifact-prompt-title" id={titleId}>
        {title}
      </p>
      {state === "failed" && (
        <p className="cc-artifact-prompt-detail" role="alert">
          {t("widgets.pinRequest.failed")}
        </p>
      )}
      <div className="cc-artifact-prompt-actions">
        <button
          type="button"
          className="cc-artifact-button"
          data-primary="true"
          data-widget-pin-accept="true"
          aria-disabled={!ready || state === "pinning"}
          onClick={() => {
            if (!ready || state === "pinning") return;
            setState("pinning");
            pin().then(onPinned, () => setState("failed"));
          }}
        >
          {t("widgets.surface.pin")}
        </button>
        <button type="button" className="cc-artifact-button" data-widget-pin-decline="true" onClick={onNotNow}>
          {t("widgets.pinRequest.notNow")}
        </button>
      </div>
    </section>
  );
}
