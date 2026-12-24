import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";

import type { WebSessionEnd } from "@clarkcant/contracts";

import { DotGrid } from "./dot-grid.tsx";
import { fillMessage } from "./i18n/fill-message.ts";
import { useT } from "./i18n/locale-context.tsx";
import type { MessageKey } from "./i18n/messages.ts";
import { LanguageSwitch } from "./LanguageSwitch.tsx";
import type { SignInRefusal, WebAccessPhase } from "./web-access.ts";
import { KeptCopyView } from "./workspace/projection/kept-copy.tsx";

/**
 * The command that makes a code, spelled once: the sign-in screen and Settings both show it. Clark is installed as a
 * folder, where pnpm runs its command, or as a container that has the command inside; a page cannot tell which.
 */
export const SIGN_IN_COMMAND = "pnpm clarkcant web code";
export const SIGN_IN_COMMAND_IN_DOCKER = "docker compose exec clarkcant clarkcant web code";

const ENDED: Partial<Record<WebSessionEnd, MessageKey>> = {
  expired: "webAccess.ended.expired",
  revoked: "webAccess.ended.revoked",
  "signed-out": "webAccess.ended.signedOut",
  "wrong-workspace": "webAccess.ended.wrongWorkspace",
};

const REFUSED: Record<Exclude<SignInRefusal["why"], "throttled">, MessageKey> = {
  unknown: "webAccess.refused.unknown",
  used: "webAccess.refused.used",
  expired: "webAccess.refused.expired",
  unreachable: "webAccess.refused.unreachable",
  failed: "webAccess.refused.failed",
};

function refusalText(refusal: SignInRefusal, t: (key: MessageKey) => string): string {
  return refusal.why === "throttled"
    ? fillMessage(t("webAccess.refused.throttled"), { seconds: refusal.retryAfterSeconds })
    : t(REFUSED[refusal.why]);
}

export interface WebSignInProps {
  /** Any answer but "signed in", which has the conversation to show instead. */
  phase: Exclude<WebAccessPhase, { kind: "signed-in" | "absent" }>;
  onSignIn: (code: string) => Promise<void>;
  onRetry: () => void;
  onReload: () => void;
}

/**
 * What a browser sees before it is let in.
 *
 * One screen for one question. A browser that was signed in and no longer is learns which of the reasons it was, and
 * what became of its work; a page and a node that do not speak the same version say which one is behind, because the
 * thing to do is different for each.
 */
export function WebSignIn({ phase, onSignIn, onRetry, onReload }: WebSignInProps): ReactElement {
  if (phase.kind === "checking") return <WebConnecting />;
  return (
    <WebAccessShell kind={phase.kind}>
      <WebAccessMessage phase={phase} onSignIn={onSignIn} onRetry={onRetry} onReload={onReload} />
      <LanguageSwitch />
    </WebAccessShell>
  );
}

/** The moment before there is anything to show: the node was asked, and has not answered yet. */
export function WebConnecting(): ReactElement {
  const t = useT();
  return (
    <WebAccessShell kind="checking">
      <p role="status">{t("webAccess.connecting")}</p>
    </WebAccessShell>
  );
}

function WebAccessShell({ kind, children }: { kind: WebAccessPhase["kind"]; children: ReactNode }): ReactElement {
  return (
    <main className="cc-shell" data-view="hero" data-web-access={kind}>
      <DotGrid />
      <div className="cc-body">
        <div className="cc-scroll">
          <div className="cc-empty">{children}</div>
        </div>
      </div>
    </main>
  );
}

type NotLetIn = Exclude<WebSignInProps["phase"], { kind: "checking" }>;

function WebAccessMessage({ phase, onSignIn, onRetry, onReload }: Omit<WebSignInProps, "phase"> & { phase: NotLetIn }): ReactElement {
  const t = useT();
  switch (phase.kind) {
    case "signed-out":
      return <SignInForm ended={phase.ended} refusal={phase.refusal} onSignIn={onSignIn} />;
    case "unreachable":
      return (
        <>
          <Notice title={t("webAccess.unreachable.title")} body={t("webAccess.unreachable.body")}>
            <button type="button" className="cc-chip" data-web-access-retry="true" onClick={onRetry}>
              {t("webAccess.retry")}
            </button>
          </Notice>
          <KeptCopyView />
        </>
      );
    case "page-too-old":
      return (
        <Notice title={t("webAccess.pageTooOld.title")} body={t("webAccess.pageTooOld.body")}>
          <button type="button" className="cc-chip" data-web-access-reload="true" onClick={onReload}>
            {t("webAccess.pageTooOld.action")}
          </button>
        </Notice>
      );
    case "node-too-old":
      return (
        <Notice title={t("webAccess.nodeTooOld.title")} body={t("webAccess.nodeTooOld.body")}>
          <button type="button" className="cc-chip" data-web-access-retry="true" onClick={onRetry}>
            {t("webAccess.retry")}
          </button>
        </Notice>
      );
    case "address-refused":
      return (
        <Notice title={t("webAccess.address.title")} body={t("webAccess.address.body")}>
          {phase.reason !== "" && (
            // The node's own sentence names the address and the flag: for whoever runs the server, not for everyone.
            <details className="cc-text-alt" data-out-of-scope-i18n="node-reason">
              <summary>{t("webAccess.details")}</summary>
              <p>{phase.reason}</p>
            </details>
          )}
        </Notice>
      );
  }
}

function Notice({ title, body, children }: { title: string; body: string; children?: ReactNode }): ReactElement {
  return (
    <section className="cc-web-access" role="alert">
      <h1>{title}</h1>
      <p>{body}</p>
      {children}
    </section>
  );
}

function SignInForm({
  ended,
  refusal,
  onSignIn,
}: {
  ended: WebSessionEnd;
  refusal: SignInRefusal | undefined;
  onSignIn: (code: string) => Promise<void>;
}): ReactElement {
  const t = useT();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [empty, setEmpty] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // A code that is spent or out of date is never right again, so it goes; one that may only be mistyped stays to be fixed.
  useEffect(() => {
    if (refusal?.why === "used" || refusal?.why === "expired") setCode("");
    if (refusal !== undefined) input.current?.focus();
  }, [refusal]);

  const endedKey = ENDED[ended];
  const problem = empty ? t("webAccess.signIn.empty") : refusal === undefined || busy ? undefined : refusalText(refusal, t);
  return (
    <section className="cc-web-access">
      <h1>{t("webAccess.signIn.title")}</h1>
      {endedKey !== undefined && (
        <p role="status" data-web-session-ended={ended}>
          {t(endedKey)}
        </p>
      )}
      <p id="cc-sign-in-how">{t("webAccess.signIn.body")}</p>
      <code className="cc-web-access-command">{SIGN_IN_COMMAND}</code>
      <details className="cc-web-access-other">
        <summary>{t("webAccess.signIn.docker")}</summary>
        <code className="cc-web-access-command">{SIGN_IN_COMMAND_IN_DOCKER}</code>
      </details>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          if (code.trim() === "") {
            setEmpty(true);
            input.current?.focus();
            return;
          }
          setBusy(true);
          void onSignIn(code).finally(() => {
            if (mounted.current) setBusy(false);
          });
        }}
      >
        <label className="cc-credential-field">
          <span>{t("webAccess.signIn.code")}</span>
          <input
            ref={input}
            type="text"
            value={code}
            autoFocus
            autoComplete="one-time-code"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            maxLength={80}
            aria-describedby="cc-sign-in-how"
            aria-invalid={problem !== undefined}
            {...(problem === undefined ? {} : { "aria-errormessage": "cc-sign-in-problem" })}
            data-sign-in-code="true"
            onChange={(event) => {
              setEmpty(false);
              setCode(event.target.value);
            }}
          />
        </label>
        {problem !== undefined && (
          <p id="cc-sign-in-problem" role="alert" data-sign-in-refused={empty ? "empty" : refusal?.why}>
            {problem}
          </p>
        )}
        {/* aria-disabled, not disabled: a disabled button drops keyboard focus while the code is being checked. */}
        <button type="submit" className="cc-chip" data-sign-in-submit="true" aria-disabled={busy}>
          {t(busy ? "webAccess.signIn.submitting" : "webAccess.signIn.submit")}
        </button>
      </form>
    </section>
  );
}
