import { type ReactElement, useCallback, useEffect, useId, useRef, useState } from "react";

import { stripBidiControls } from "@clarkcant/contracts";

import { desktopBridge, openInSystemBrowser } from "./desktop-compact.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import { useT } from "./i18n/locale-context.tsx";
import type { MessageKey } from "./i18n/messages.ts";
import { keyboardIsBesideFrame } from "./widget-artifacts.tsx";

/**
 * The host's side of a widget's `host.openExternal`.
 *
 * A widget asks whenever it likes, with or without a press, so asking opens nothing. The host draws a question outside
 * the frame that shows where the address leads, and the page opens only when the person presses the host's button. The
 * widget cannot draw there, press it, or learn the answer. The widget chooses when to ask, so the button answers only
 * once the question has been in front of the person for a moment.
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

/** How long the question is in front of the person before Open answers: long enough that a press is about this question. */
export const LINK_READING_MS = 1_000;

/**
 * Says `true` once `attended` has held for the whole reading time, and `false` again as soon as it does not, so a second
 * press of a double press, or the press that brings the window back, is not taken for an answer. Returns what stops it.
 */
export function watchReadingPause(say: (ready: boolean) => void, attended: () => boolean): () => void {
  let since: number | undefined;
  const look = (): void => {
    if (!attended()) since = undefined;
    else since ??= Date.now();
    say(since !== undefined && Date.now() - since >= LINK_READING_MS);
  };
  look();
  // Asked again and again rather than by events: a window that had the keyboard inside a frame hears none of its own.
  const timer = setInterval(look, 100);
  return () => clearInterval(timer);
}

export const windowIsAttended = (): boolean => document.visibilityState === "visible" && document.hasFocus();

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

  const clear = useCallback(() => {
    asking.current = false;
    setRequest(undefined);
    setAnnouncement("");
  }, []);
  // A question belongs to the widget that asked it.
  useEffect(() => clear, [input.instanceId, clear]);

  const open = useCallback((raw: string) => {
    if (asking.current) return;
    const address = webAddress(raw);
    asking.current = address !== undefined;
    setRequest(address === undefined ? { kind: "refused" } : { kind: "ask", address });
  }, []);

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
  onAnnounce,
}: {
  request: Request;
  widgetTitle: string | undefined;
  opener: (url: string) => (() => void) | undefined;
  onDone: () => void;
  onAnnounce: (text: string) => void;
}): ReactElement {
  const t = useT();
  const titleId = useId();
  const section = useRef<HTMLElement>(null);
  const title = useRef<HTMLParagraphElement>(null);
  const [copied, setCopied] = useState<"copied" | "failed" | undefined>(undefined);
  const address = request.kind === "ask" ? request.address : undefined;
  const openHere = address === undefined ? undefined : opener(address.url);
  /** Which question has been in front of the person long enough: each one is waited for on its own. */
  const [read, setRead] = useState<Request | undefined>(undefined);
  const ready = read === request;
  useEffect(() => watchReadingPause((value) => setRead(value ? request : undefined), windowIsAttended), [request]);

  // The question takes the keyboard only from beside the frame, and at its title: the widget chose when to ask, and a
  // key pressed for the widget a moment earlier must not land on Open.
  useEffect(() => {
    setCopied(undefined);
    if (keyboardIsBesideFrame(section.current)) title.current?.focus();
    else onAnnounce(title.current?.textContent ?? "");
  }, [address?.url, onAnnounce]);

  /** Put the keyboard back in the widget when it was here, rather than at the start of the page. */
  const done = (): void => {
    if (section.current?.contains(document.activeElement) === true) section.current.parentElement?.querySelector("iframe")?.focus();
    onDone();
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
        if (event.key !== "Escape") return;
        event.stopPropagation();
        done();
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
          <button
            type="button"
            className="cc-artifact-button"
            data-primary="true"
            data-widget-link-open="true"
            // Not `disabled`: it keeps its place in the tab order while the question is being read.
            aria-disabled={ready ? undefined : true}
            onClick={() => {
              if (!ready) return;
              openHere();
              done();
            }}
          >
            {t("widgets.link.open")}
          </button>
        )}
        {address !== undefined && (
          <button type="button" className="cc-artifact-button" data-widget-link-copy="true" onClick={() => copy(address.url)}>
            {t("widgets.link.copy")}
          </button>
        )}
        <button type="button" className="cc-artifact-button" data-widget-link-close="true" onClick={done}>
          {t(openHere === undefined ? "widgets.artifacts.dismiss" : "widgets.artifacts.cancel")}
        </button>
      </div>
      {copied !== undefined && (
        <p className="cc-artifact-prompt-detail" role="status">
          {t(copied === "copied" ? "widgets.link.copied" : "widgets.link.copyFailed")}
        </p>
      )}
    </section>
  );
}
