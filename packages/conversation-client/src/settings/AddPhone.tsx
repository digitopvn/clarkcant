import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";

import { WEB_SIGN_IN_CODE_TTL_MS } from "@clarkcant/contracts";

import type { GatewayClient, PhoneLink } from "../api.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import { qrModules, qrPath } from "../qr-code.ts";

/**
 * Letting a phone in: the one-time sign-in link, as a picture to point the phone's camera at and as text.
 *
 * Whoever opens the link is in, so it is kept in this component and nowhere else: not in the page's address or storage, not
 * in a log, not in the conversation. It leaves the screen when a phone has used it, when it runs out, and when it is taken
 * back. How long it lasts is counted from when it arrived, so a clock set wrong on either computer shows nothing false.
 */

const LOOK_EVERY_MS = 2_000;
const LIFETIME_MS = WEB_SIGN_IN_CODE_TTL_MS;

type Outcome = "used" | "expired" | "withdrawn" | "failed";
type Copied = "copied" | "copyFailed";

export function AddPhone({ client, openAt, onUsed }: { client: GatewayClient; openAt: string | null; onUsed: () => void }): ReactElement {
  const t = useT();
  const [link, setLink] = useState<(PhoneLink & { until: number }) | undefined>(undefined);
  const [now, setNow] = useState(() => performance.now());
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [copied, setCopied] = useState<Copied | undefined>(undefined);
  const [stuck, setStuck] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const focusOpener = useRef(false);
  // Once the button is back on the page: a frame asked for earlier can run before it is drawn.
  useEffect(() => {
    if (link !== undefined || !focusOpener.current) return;
    focusOpener.current = false;
    opener.current?.focus();
    // Every render: the watch can have taken the link away before the answer to the press arrived.
  });

  const used = useRef(onUsed);
  useEffect(() => {
    used.current = onUsed;
  }, [onUsed]);

  useEffect(() => {
    if (link === undefined) return undefined;
    let live = true;
    const over = (why: Outcome): void => {
      if (!live) return;
      live = false;
      setLink(undefined);
      setOutcome(why);
      if (why === "used") used.current();
    };
    const look = async (): Promise<void> => {
      setNow(performance.now());
      if (performance.now() >= link.until) return over("expired");
      try {
        const state = await client.phoneLinkState(link.ref);
        if (state !== "waiting") over(state);
      } catch {
        // Not answered this time. The link is shown until it runs out, and is asked about again.
      }
    };
    const timer = setInterval(() => void look(), LOOK_EVERY_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [client, link]);

  const make = async (): Promise<void> => {
    if (busy || openAt === null) return;
    setBusy(true);
    setOutcome(undefined);
    setCopied(undefined);
    setStuck(false);
    try {
      const made = await client.makePhoneLink(openAt);
      const at = performance.now();
      setNow(at);
      setLink({ ...made, until: at + LIFETIME_MS });
    } catch {
      setOutcome("failed");
    }
    setBusy(false);
  };

  const withdraw = async (): Promise<void> => {
    if (busy || link === undefined) return;
    setBusy(true);
    setStuck(false);
    try {
      const state = await client.withdrawPhoneLink(link.ref);
      focusOpener.current = true;
      setLink(undefined);
      setOutcome(state === "waiting" ? "failed" : state);
      if (state === "used") onUsed();
    } catch {
      // Still good, so still shown: hiding it would say a phone can no longer come in with it.
      setStuck(true);
    }
    setBusy(false);
  };

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(link?.url ?? "");
      setCopied("copied");
    } catch {
      setCopied("copyFailed");
    }
  };

  if (openAt === null) return <p className="cc-panel-note" data-phone="nowhere">{t("webAccess.phone.nowhere")}</p>;
  return (
    <div data-phone={link === undefined ? "closed" : "showing"}>
      {link === undefined ? (
        <div className="cc-panel-row">
          <button ref={opener} type="button" className="cc-action" data-phone-add="true" aria-disabled={busy} onClick={() => void make()}>
            {t(busy ? "webAccess.phone.making" : "webAccess.phone.add")}
          </button>
        </div>
      ) : (
        <PhoneLinkCard url={link.url} minutesLeft={(link.until - now) / 60_000} busy={busy} copied={copied} onCopy={() => void copy()} onWithdraw={() => void withdraw()} />
      )}
      <p className="cc-panel-note" role="status" data-phone-outcome={stuck ? "stuck" : outcome} data-tone={stuck || outcome === "failed" ? "error" : undefined}>
        {stuck ? t("webAccess.phone.stuck") : outcome === undefined ? "" : t(`webAccess.phone.${outcome}`)}
      </p>
    </div>
  );
}

export interface PhoneLinkCardProps {
  url: string;
  minutesLeft: number;
  busy: boolean;
  copied: Copied | undefined;
  onCopy: () => void;
  onWithdraw: () => void;
}

export function PhoneLinkCard({ url, minutesLeft, busy, copied, onCopy, onWithdraw }: PhoneLinkCardProps): ReactElement {
  const t = useT();
  const modules = useMemo(() => qrModules(url), [url]);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => card.current?.focus(), []);
  const minutes = Math.ceil(minutesLeft);
  // Four modules of white around it, which a reader needs, whatever the colours of the page.
  const size = (modules?.length ?? 0) + 8;
  return (
    <div ref={card} className="cc-phone-link" tabIndex={-1} role="group" aria-label={t("webAccess.phone.add")}>
      {modules !== undefined && (
        <svg className="cc-phone-code" viewBox={`-4 -4 ${String(size)} ${String(size)}`} shapeRendering="crispEdges" role="img" aria-label={t("webAccess.phone.picture")}>
          <rect x="-4" y="-4" width={size} height={size} fill="#fff" />
          <path d={qrPath(modules)} fill="#000" />
        </svg>
      )}
      <div className="cc-phone-link-text">
        <p>{t(modules === undefined ? "webAccess.phone.open" : "webAccess.phone.scan")}</p>
        <code className="cc-machine-code" data-phone-link="true">{url}</code>
        <p className="cc-panel-note" data-phone-left={minutes}>
          {minutes > 1 ? fillMessage(t("webAccess.phone.left"), { minutes }) : t("webAccess.phone.leftLast")}
        </p>
        {url.startsWith("http:") && <p className="cc-panel-note" data-phone-network="private">{t("webAccess.phone.network")}</p>}
        <div className="cc-panel-row">
          <button type="button" className="cc-action" data-phone-copy="true" onClick={onCopy}>{t("webAccess.phone.copy")}</button>
          <button type="button" className="cc-action" data-phone-withdraw="true" aria-disabled={busy} onClick={onWithdraw}>{t("webAccess.phone.withdraw")}</button>
        </div>
        <p className="cc-panel-note" role="status" data-tone={copied === "copyFailed" ? "error" : undefined}>
          {copied === undefined ? "" : t(`webAccess.phone.${copied}`)}
        </p>
      </div>
    </div>
  );
}
