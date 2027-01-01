import { type ReactElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  Conversation,
  DesktopChrome,
  DotGrid,
  DetachedWidgetSurface,
  LanguageSwitch,
  LocaleProvider,
  type DetachedBridge,
  GatewayClient,
  LocalPhotoTray,
  ORB_DRAW_SIZE,
  ORB_RADIUS,
  Orb,
  WebConnecting,
  WebSignIn,
  desktopBridge,
  installStyles,
  letGoOfKept,
  readStoredTheme,
  resolveTheme,
  sessionFromBridge,
  systemPrefersLight,
  takeQueryToken,
  takeSignInCode,
  useLocale,
  useNodeLanguage,
  useLocalPhotos,
  useNodeEvents,
  useOrbProfile,
  useWebAccess,
} from "@clarkcant/conversation-client";

// The Clark version this app was built as: a release stamps it into every app's manifest (`tools/release/clark-version.mjs`).
import webPackage from "../package.json" with { type: "json" };

/**
 * Browser client entry.
 *
 * There are three ways in, asked in this order:
 *
 *   1. the desktop shell hands its window the node's token over a private bridge;
 *   2. a developer opens the page with the token in its address, against a node on their own machine;
 *   3. any other browser is signed in by the node that served the page (`useWebAccess`), and never sees that token.
 *
 * What a page is opened with is taken out of its address before anything is drawn, so neither a token nor a sign-in
 * code is left in history, in a bookmark or on a shared screen.
 */
const pageAddress = {
  href: window.location.href,
  replace: (href: string): void => window.history.replaceState(window.history.state, "", href),
};
const signInCode = takeSignInCode(pageAddress);
const queryToken = takeQueryToken({ ...pageAddress, href: window.location.href });

/**
 * Install the stylesheet for the theme the user actually chose.
 *
 * This was the literal `"dark"` and that was a bug with a misleading shape. The pre-paint script
 * applied the stored choice correctly, then this line overwrote it with dark a moment later — so
 * the preference was stored, read back, and thrown away, and a light preference returned as dark
 * on every reload. Found by `apps/web/e2e/appearance.spec.ts`, which is the only place it was
 * visible: reading either half of the code on its own looks right.
 */
installStyles(resolveTheme(readStoredTheme(), systemPrefersLight()));

function readToken(): string {
  if (queryToken !== undefined) {
    // Kept only for this tab: a bearer token does not belong in durable browser storage.
    window.sessionStorage.setItem("cc_token", queryToken);
    return queryToken;
  }
  return window.sessionStorage.getItem("cc_token") ?? "";
}

function namedGateway(): string | null {
  return new URLSearchParams(window.location.search).get("gateway");
}

/** The conversation this tab is on. An empty value is a start screen the person chose; null is a tab that never had one. */
const CONVERSATION_KEY = "cc_conversation";
/** The home of the desktop window this tab is, as the shell named it. */
const HOME_KEY = "cc_home";

export function App(): ReactElement {
  /*
   * The detached widget window.
   *
   * It is served from this same app and shows none of it. The window holds no token, so this branch is taken
   * before anything that would read one - not the bridge, not the URL, not session storage - and what remains is
   * the widget the host handed over. That ordering is the design rather than a detail: a detached window that read
   * a token on its way to rendering would be a window that could read the whole conversation.
   *
   * The branch is a return rather than a flag threaded through everything below, because there is nothing below
   * that this window has any use for.
   */
  /*
   * SAFETY: `clarkcantDetached` is injected into the page by the desktop shell's `contextBridge`, so it exists at
   * runtime and in no type. The assertion is narrow (an optional property, read once) and the value is validated
   * by use: a bridge without `bootstrap` produces a refusal in the surface rather than a crash here.
   */
  const detachedBridge = (window as unknown as { clarkcantDetached?: DetachedBridge }).clarkcantDetached;
  if (new URLSearchParams(window.location.search).get("detached") === "1" && detachedBridge !== undefined) {
    return <DetachedWidgetSurface bridge={detachedBridge} />;
  }

  const language = useLocale();
  /**
   * The token, from the desktop shell when there is one and from the page otherwise.
   *
   * The shell hands it over through a named bridge rather than through the URL, where it would be visible in
   * history and in the address bar. That answer arrives over IPC, so the client exists unauthenticated for the
   * moment it takes and is rebuilt when the token arrives; a browser has no bridge and answers nothing, which
   * leaves the URL and session storage exactly as they were.
   */
  const [bridgeOrUrlToken, setToken] = useState(readToken);
  /* The desktop's home, kept beside its token so that a reload has both at once. */
  const [homeId, setHomeId] = useState(() => window.sessionStorage.getItem(HOME_KEY) ?? undefined);
  /*
   * A browser that was given nothing asks the node that served this page whether it is signed in. A page that names a
   * gateway or already holds a token has said where to go, and the desktop window waits for its bridge.
   */
  const [asksToSignIn] = useState(() => bridgeOrUrlToken === "" && namedGateway() === null && desktopBridge() === undefined);
  const web = useWebAccess({ enabled: asksToSignIn, code: signInCode });
  const signedIn = web.phase.kind === "signed-in" ? web.phase : undefined;
  const isWebSession = signedIn !== undefined;
  const token = signedIn?.proof ?? bridgeOrUrlToken;
  const baseUrl = signedIn === undefined ? (namedGateway() ?? "http://127.0.0.1:8765") : window.location.origin;

  useEffect(() => {
    let cancelled = false;
    void sessionFromBridge().then((session) => {
      if (cancelled || session === undefined) return;
      window.sessionStorage.setItem("cc_token", session.token);
      if (session.homeId === undefined) window.sessionStorage.removeItem(HOME_KEY);
      else window.sessionStorage.setItem(HOME_KEY, session.homeId);
      setHomeId(session.homeId);
      setToken(session.token);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Memoised: passing a fresh client into the conversation on every render would make its
  // load effect depend on a new object each time and re-run without end.
  const { ended: onEnded } = web;
  const client = useMemo(
    () => new GatewayClient({ baseUrl, token, appVersion: webPackage.version, ...(isWebSession ? { session: { onEnded } } : {}) }),
    [baseUrl, isWebSession, onEnded, token],
  );

  /*
   * Someone took this browser's access away, or its owner left: nothing it was writing or had kept stays behind on it.
   * A session that only ran out leaves the drafts for the person to come back to.
   */
  const endedBy = web.phase.kind === "signed-out" ? web.phase.ended : undefined;
  useEffect(() => {
    if (endedBy !== undefined) return letGoOfKept(endedBy);
    return undefined;
  }, [endedBy]);

  // Nothing below is mounted before this browser is let in, so no request is made with nothing to show for itself.
  if (web.phase.kind !== "signed-in" && web.phase.kind !== "absent") {
    return (
      <LocaleProvider value={language}>
        <WebSignIn phase={web.phase} onSignIn={web.signIn} onRetry={web.recheck} onReload={() => window.location.reload()} />
      </LocaleProvider>
    );
  }
  return <Workspace client={client} connected={token !== ""} isWebSession={isWebSession} homeId={isWebSession ? undefined : homeId} />;
}

interface WorkspaceProps {
  client: GatewayClient;
  /** Whether there is anything to authenticate with. Without it the screen says how to connect. */
  connected: boolean;
  /** Whether this browser was signed in by the node that served the page, rather than handed the node's token. */
  isWebSession: boolean;
  /** The home the desktop shell handed this window over for. */
  homeId: string | undefined;
}

function Workspace({ client, connected, isWebSession, homeId }: WorkspaceProps): ReactElement {
  const language = useLocale();
  const { t } = language;
  useNodeLanguage(client, connected, language.locale);
  const photos = useLocalPhotos();

  /*
   * Whether this browser has been through the first-run screen.
   *
   * In the browser rather than on the node, deliberately: the question is whether this person has seen it, and a node
   * that answered would answer for every browser that ever connects to it.
   */
  const [onboarded, setOnboarded] = useState(() => window.localStorage.getItem("cc_onboarded") === "1");

  /*
   * A browser that has just been signed in opens what the workspace was last on.
   *
   * There is one workspace, and it carries on whichever screen it is seen from: work that was started in another browser
   * is on this one's screen rather than behind a list the person has to know to open. Only a tab that has never been on
   * a conversation looks; one that is on a conversation, or on a start screen the person asked for, stays there.
   */
  const [finding, setFinding] = useState(() => isWebSession && window.sessionStorage.getItem(CONVERSATION_KEY) === null);
  useEffect(() => {
    if (!finding) return;
    let cancelled = false;
    void client
      .listConversations()
      .then(({ conversations }) => {
        if (cancelled) return;
        const latest = conversations[0]?.conversationId;
        // Kept either way: what is written next on a start screen is not replaced by a conversation begun elsewhere.
        window.sessionStorage.setItem(CONVERSATION_KEY, latest ?? "");
        if (latest === undefined) return;
        // The introduction is for somebody who has not used Clark yet, and this workspace has been used.
        window.localStorage.setItem("cc_onboarded", "1");
        setOnboarded(true);
      })
      // A node that cannot say is no reason to keep somebody out: the start screen offers earlier work as well.
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setFinding(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client, finding]);

  /**
   * The personalized orb, resolved from what this node stored.
   *
   * Resolved by the shared hook rather than here, because the settings surface writes the same preferences and
   * has to be able to re-resolve them: writing a profile changes the orb that is on screen, not the one that
   * appears after a reload. Undefined until the node answers, and it stays undefined on failure — the orb is the
   * product's own face, so a node that cannot answer for a preference must not be why it is missing.
   */
  const { profile: orbProfile, refresh: refreshOrbProfile } = useOrbProfile(client);

  /**
   * What the node says it already has.
   *
   * Undefined until it answers, and the full walk is the fallback: asking is the recoverable failure, because a question
   * skipped by mistake cannot be asked again, and the answer decides which steps are worth showing at all.
   */
  const [readiness, setReadiness] = useState<{ model: boolean; credentials: string[] } | undefined>(undefined);

  /** The surface the orb reads the pointer against, so its glow reacts here as it does once the app is open. */
  const shellRef = useRef<HTMLDivElement>(null);
  const welcomeOrb = useRef<HTMLDivElement>(null);
  const [welcomeSize, setWelcomeSize] = useState(0);

  // The shell can resize while this surface is hidden behind the compact Orb.
  // Mount at its visible size so a restore cannot leave a one-pixel drawing buffer.
  // Measured again once the last conversation was looked for: the screen shown meanwhile has no place for the Orb.
  useLayoutEffect(() => {
    const anchor = welcomeOrb.current;
    if (!anchor) return;
    const observer = new ResizeObserver(() => setWelcomeSize(anchor.clientWidth));
    observer.observe(anchor);
    return () => observer.disconnect();
  }, [onboarded, finding]);

  /**
   * Which mounting of the conversation is on screen.
   *
   * Opening another conversation from the inbox changes the remembered id and bumps this, so the conversation is
   * mounted afresh on the new record instead of each of its hooks having to learn that its conversation changed
   * under it. It is the same thing a reload does, without the reload.
   */
  const [conversationKey, setConversationKey] = useState(0);

  /*
   * Read regardless of whether the first run is over.
   *
   * It used to be fetched only while onboarding, which was right when its only reader was the wizard. The
   * conversation now asks whether this node has a model, and a fact about the node does not stop being true
   * once somebody has pressed Get Started — so guarding this on `onboarded` meant the setup card appeared
   * during the first run and never again.
   */
  const readSetup = useCallback(async (): Promise<void> => {
    const answer = await client.readiness().catch(() => undefined);
    // A node that cannot answer is treated as unanswered rather than as ready: the cost of asking unnecessarily is a
    // skipped question, and the cost of not asking is a step nobody can complete. A second look that fails says
    // nothing new, so what the node said last stands; and one that finds the same changes nothing on screen.
    setReadiness((known) =>
      answer === undefined ? known ?? { model: false, credentials: [] } : known?.model === answer.model ? known : answer);
  }, [client]);
  useEffect(() => void readSetup(), [onboarded, readSetup]);
  // A model pick, a finished sign-in or a saved key changes the answer while the page is open.
  useEffect(() => {
    const read = (): void => void readSetup();
    const stops = [client.onModelChange(read), client.onCredentialsChange(read)];
    return () => stops.forEach((stop) => stop());
  }, [client, readSetup]);

  // The same answer changed by another surface: a key saved or a model picked from the command line or another tab.
  useNodeEvents(client, {
    topics: ["readiness.changed", "model.changed"],
    enabled: connected,
    readOnStart: false,
    fallbackMs: 0,
    load: readSetup,
  });

  /*
   * What somebody sees the first time.
   *
   * The welcome screen offers setup and a private local edit. Everything else this interface needs — a
   * provider, a model, a key — is asked for when it is needed and with the reason in front of the person, rather
   * than as a form in front of a thing they have not used yet.
   *
   * This was a four-step wizard: welcome, then provider, then model, then key. It asked before anything had been
   * tried — which is how a real key ends up in a screenshot — and it dead-ended whenever the machine had no
   * provider to offer, which is the state a fresh install is most likely to be in. The steps are gone. What a
   * node still needs is asked for by the conversation, when a turn actually needs it.
   */
  if (finding) return <WebConnecting />;

  if (!onboarded) {
    const start = (): void => {
      // Written before the state flips, so a reload during the transition does not show this screen again.
      window.localStorage.setItem("cc_onboarded", "1");
      setOnboarded(true);
    };

    return (
      <div className="cc-shell" data-view="hero" data-onboarding="true" ref={shellRef} {...photos.zone}>
        {photos.editor}
        {/* A frameless desktop window can only be dragged by this strip; it renders nothing in a browser. */}
        <DesktopChrome recovery={photos.recovery} />
        <DotGrid />
        <div className="cc-body">
          <div className="cc-scroll">
            <div className="cc-empty">
              {/* The welcome Orb stays in the flow when drafts change the height or the person scrolls. */}
              <div className="cc-hero-orb" ref={welcomeOrb}>
                {welcomeSize > 0 && (
                  <Orb
                    size={ORB_DRAW_SIZE}
                    layoutScale={welcomeSize / ORB_DRAW_SIZE}
                    radius={ORB_RADIUS}
                    className="cc-empty-orb"
                    label="ClarkCant"
                    maxPixelRatio={1.25}
                    pointerTarget={shellRef}
                    {...(orbProfile === undefined ? {} : { profile: orbProfile })}
                  />
                )}
              </div>
              <h1>ClarkCant</h1>
              <p>{t("shell.onboarding.tagline")}</p>
              <button type="button" className="cc-chip" data-onboarding-start="true" onClick={start}>
                {t("shell.onboarding.start")}
              </button>
              <LocalPhotoTray photos={photos} />
              <LocaleProvider value={language}>
                <LanguageSwitch />
              </LocaleProvider>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!connected) {
    return (
      // The same shape the start screen uses, so the two screens centre their content the same way:
      // `data-view="hero"` is what tells the layout to centre the group rather than stack it from the
      // top, and `.cc-body` is the region that does the centring.
      <div className="cc-shell" data-view="hero" {...photos.zone}>
        {photos.editor}
        <DesktopChrome recovery={photos.recovery} />
        <DotGrid />
        <header className="cc-header">
          <div className="cc-brand">
            <span className="cc-orb" aria-hidden="true" />
            <span>ClarkCant</span>
          </div>
          <div className="cc-status">
            <span className="cc-dot" data-state="offline" aria-hidden="true" />
            {t("shell.onboarding.noToken")}
          </div>
        </header>
        <div className="cc-body">
          <div className="cc-scroll">
            <div className="cc-empty">
              <h1>{t("shell.onboarding.notConnectedHeading")}</h1>
              <p data-needs-token="true">
                {t("shell.onboarding.notConnectedBody")}{" "}
                <code>{t("shell.onboarding.notConnectedExample")}</code>. {t("shell.onboarding.notConnectedTokenNote")}
              </p>
              <LocalPhotoTray photos={photos} />
              <LocaleProvider value={language}>
                <LanguageSwitch />
              </LocaleProvider>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // The conversation id lives in session storage, so reopening the tab resumes the same
  // conversation without introducing a session picker the user would have to learn.
  const remembered = window.sessionStorage.getItem(CONVERSATION_KEY);
  const existing = remembered === null || remembered === "" ? undefined : remembered;

  return (
    <Conversation
      key={conversationKey}
      client={client}
      localPhotos={photos}
      // Spread rather than passing undefined: with exactOptionalPropertyTypes an optional
      // prop may be absent, but may not be explicitly undefined.
      {...(existing === undefined ? {} : { conversationId: existing })}
      {...(homeId === undefined ? {} : { homeId })}
      onConversationReady={(conversationId) => window.sessionStorage.setItem(CONVERSATION_KEY, conversationId)}
      // Remembering the conversation and forgetting it belong in the same place. Without this the
      // start screen would appear and the next reload would pull the old conversation back. A signed-in browser keeps
      // that the start screen was chosen, because one that remembers nothing opens the latest conversation.
      onSessionReset={() =>
        isWebSession ? window.sessionStorage.setItem(CONVERSATION_KEY, "") : window.sessionStorage.removeItem(CONVERSATION_KEY)
      }
      onOpenConversation={(conversationId) => {
        window.sessionStorage.setItem(CONVERSATION_KEY, conversationId);
        setConversationKey((key) => key + 1);
      }}
      {...(orbProfile === undefined ? {} : { orbProfile })}
      /*
       * What the node still needs, so the conversation can offer it where a turn actually needs it. The
       * wizard used to ask this before anything had been tried; this asks it in the place the answer is
       * used, and only when the answer is missing. Once the node has answered, a model it has is said too, so the
       * start screen stops hedging about one that might be missing.
       */
      {...(readiness === undefined ? {} : { needsModel: !readiness.model })}
      onSetupChange={readSetup}
      // The orb is drawn by this host, so this host is what re-resolves it after a settings write.
      onOrbChange={refreshOrbProfile}
    />
  );
}
