import { type ReactElement, useCallback, useEffect, useId, useRef, useState } from "react";

import { stripBidiControls } from "@clarkcant/contracts";

import { desktopBridge, openInSystemBrowser } from "./desktop-compact.ts";
import { QuestionButton, useHostQuestion, useRefusalPause } from "./host-question.tsx";
import { fillMessage } from "./i18n/fill-message.ts";
import { useT } from "./i18n/locale-context.tsx";
import type { MessageKey } from "./i18n/messages.ts";
import { keyboardIsBesideFrame } from "./widget-artifacts.tsx";

/**
 * The host's side of a widget's `host.openExternal`.
 *
 * A widget asks whenever it likes, with or without a press, so asking opens nothing. The host draws a question outside
 * the frame that shows where the address leads, and the page opens only when the person presses the host's button. The
 * widget cannot draw there, press it, or learn the answer. The widget chooses when to ask: what keeps that from being
 * turned against the person is `host-question.tsx`.
 */

export interface WebAddress {
  url: string;
  host: string;
}

/** The address as the person is shown it, or nothing for anything that is not a plain web address. */
export function webAddress(raw: string): WebAddress | undefined {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
  // What stands before an `@` reads like the site and is not it.
  if (parsed.username !== "" || parsed.password !== "") return undefined;
  return { url: parsed.href, host: parsed.host };
}

/**
 * How this window opens an address outside the app, or nothing when it cannot: the desktop shell hands only https to
 * the operating system, and refuses a new window of its own.
 */
export function shellLinkOpener(url: string, scope: unknown = globalThis): (() => void) | undefined {
  const bridge = desktopBridge(scope);
  if (bridge !== undefined && (bridge.openExternal === undefined || !url.startsWith("https://"))) return undefined;
  return () => openInSystemBrowser(url, scope);
}

/** A window with no way out of the app: the detached one, whose bridge has no external link on purpose. */
export const noLinkOpener = (): undefined => undefined;

type Request = { kind: "ask"; address: WebAddress } | { kind: "refused" };

export function useWidgetLinkHost(input: {
  instanceId: string;
  widgetTitle?: string | undefined;
  opener?: (url: string) => (() => void) | undefined;
}): { open: (url: string) => void; chrome: ReactElement } {
  const [request, setRequest] = useState<Request | undefined>(undefined);
  /** The question on screen. It stays until answered, so a widget cannot swap the address under a press. */
  const asking = useRef(false);
  const [announcement, setAnnouncement] = useState("");
  const refused = useRefusalPause();

  const clear = useCallback(() => {
    asking.current = false;
    setRequest(undefined);
    setAnnouncement("");
  }, []);
  // A question belongs to the widget that asked it.
  useEffect(() => clear, [input.instanceId, clear]);

  const open = useCallback(
    (raw: string) => {
      if (asking.current || refused.holds()) return;
      const address = webAddress(raw);
      asking.current = address !== undefined;
      setRequest(address === undefined ? { kind: "refused" } : { kind: "ask", address });
    },
    [refused],
  );

  const chrome = (
    <>
      <p className="cc-sr-only" role="status" data-widget-link-announce="true">
        {announcement}
      </p>
      {request === undefined ? null : (
        <LinkQuestion
          request={request}
          widgetTitle={input.widgetTitle}
          opener={input.opener ?? shellLinkOpener}
          onDone={clear}
          onTurnedDown={refused.turnedDown}
          onAnnounce={setAnnouncement}
        />
      )}
    </>
  );
  return { open, chrome };
}

/** Who asks and where to, in the question's first line. */
export function linkTitle(t: (key: MessageKey) => string, widget: string | undefined, host: string): string {
  const named = stripBidiControls(widget ?? "").trim();
  return named === ""
    ? fillMessage(t("widgets.link.title"), { host })
    : fillMessage(t("widgets.link.titleNamed"), { widget: named, host });
}

function LinkQuestion({
  request,
  widgetTitle,
  opener,
  onDone,
  onTurnedDown,
  onAnnounce,
}: {
  request: Request;
  widgetTitle: string | undefined;
  opener: (url: string) => (() => void) | undefined;
  onDone: () => void;
  onTurnedDown: () => void;
  onAnnounce: (text: string) => void;
}): ReactElement {
  const t = useT();
  const titleId = useId();
  const question = useHostQuestion<HTMLElement>(request);
  const section = question.ref;
  const title = useRef<HTMLParagraphElement>(null);
  const [copied, setCopied] = useState<"copied" | "failed" | undefined>(undefined);
  const address = request.kind === "ask" ? request.address : undefined;
  const openHere = address === undefined ? undefined : opener(address.url);

  useEffect(() => setCopied(undefined), [address?.url]);

  // Once it is on screen, the question takes the keyboard only from beside the frame, and at its title: the widget chose
  // when to ask, and a key pressed for the widget a moment earlier must not land on Open.
  useEffect(() => {
    if (!question.shown) return;
    if (keyboardIsBesideFrame(section.current)) title.current?.focus({ preventScroll: true });
    else onAnnounce(title.current?.textContent ?? "");
  }, [question.shown, address?.url, onAnnounce, section]);

  /** Put the keyboard back in the widget when it was here, rather than at the start of the page. */
  const done = (): void => {
    if (section.current?.contains(document.activeElement) === true) {
      const frame = section.current.parentElement?.querySelector("iframe");
      // Once the question is gone: a frame it lay over takes no focus until then.
      setTimeout(() => frame?.focus({ preventScroll: true }), 0);
    }
    onDone();
  };
  const turnDown = (): void => {
    onTurnedDown();
    done();
  };

  const copy = (url: string): void => {
    const clipboard = navigator.clipboard;
    if (clipboard === undefined) return setCopied("failed");
    clipboard.writeText(url).then(
      () => setCopied("copied"),
      () => setCopied("failed"),
    );
  };

  return (
    <section
      ref={section}
      className="cc-artifact-prompt"
      data-artifact-prompt={address === undefined ? "notice" : "link"}
      data-widget-link={request.kind}
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        // A space meant for the widget a moment ago must not scroll the page, and the frame with it.
        if (event.key === " " && event.target === title.current) event.preventDefault();
        if (event.key !== "Escape") return;
        event.stopPropagation();
        turnDown();
      }}
    >
      <p ref={title} tabIndex={-1} className={address === undefined ? undefined : "cc-artifact-prompt-title"} id={titleId}>
        {address === undefined ? t("widgets.link.refused") : linkTitle(t, widgetTitle, address.host)}
      </p>
      {address !== undefined && (
        <>
          <p className="cc-artifact-prompt-detail">
            <code data-widget-link-address="true">{address.url}</code>
          </p>
          <p className="cc-artifact-prompt-detail">{t(openHere === undefined ? "widgets.link.cannotOpenHere" : "widgets.link.body")}</p>
        </>
      )}
      <div className="cc-artifact-prompt-actions">
        {openHere !== undefined && (
          <QuestionButton
            question={question}
            data-primary="true"
            data-widget-link-open="true"
            onAnswer={() => {
              openHere();
              done();
            }}
          >
            {t("widgets.link.open")}
          </QuestionButton>
        )}
        {address !== undefined && (
          <QuestionButton question={question} data-widget-link-copy="true" onAnswer={() => copy(address.url)}>
            {t("widgets.link.copy")}
          </QuestionButton>
        )}
        <QuestionButton question={question} data-widget-link-close="true" onAnswer={turnDown}>
          {t(openHere === undefined ? "widgets.artifacts.dismiss" : "widgets.artifacts.cancel")}
        </QuestionButton>
      </div>
      {copied !== undefined && (
        <p className="cc-artifact-prompt-detail" role="status">
          {t(copied === "copied" ? "widgets.link.copied" : "widgets.link.copyFailed")}
        </p>
      )}
    </section>
  );
}
