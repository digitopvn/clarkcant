import { type ReactElement, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  Conversation,
  DesktopChrome,
  DotGrid,
  DetachedWidgetSurface,
  type DetachedBridge,
  GatewayClient,
  LocalPhotoTray,
  ORB_DRAW_SIZE,
  ORB_RADIUS,
  Orb,
  installStyles,
  readStoredTheme,
  resolveTheme,
  sessionFromBridge,
  systemPrefersLight,
  useLocale,
  useLocalPhotos,
  useOrbProfile,
} from "@clarkcant/conversation-client";

// The Clark version this app was built as: a release stamps it into every app's manifest (`tools/release/clark-version.mjs`).
import webPackage from "../package.json" with { type: "json" };

/**
 * Browser client entry.
 *
 * The runtime token is a development affordance read from the URL or session storage. It is
 * deliberately not a cookie: the gateway is token-authenticated, so a cookie would add a
 * CSRF surface for no benefit. A production deployment replaces this with a same-origin
 * session established by the operator's ingress, and the blueprint's requirement that the
 * web UI be served over HTTPS applies there rather than on loopback.
 */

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
  const params = new URLSearchParams(window.location.search);
  const fromUrl = params.get("token");
  if (fromUrl !== null && fromUrl !== "") {
    // Kept only for this tab: a bearer token does not belong in durable browser storage.
    window.sessionStorage.setItem("cc_token", fromUrl);
    return fromUrl;
  }
  return window.sessionStorage.getItem("cc_token") ?? "";
}

function readGateway(): string {
  const params = new URLSearchParams(window.location.search);
  return params.get("gateway") ?? "http://127.0.0.1:8765";
}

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

  /**
   * The token, from the desktop shell when there is one and from the page otherwise.
   *
   * The shell hands it over through a named bridge rather than through the URL, where it would be visible in
   * history and in the address bar. That answer arrives over IPC, so the client exists unauthenticated for the
   * moment it takes and is rebuilt when the token arrives; a browser has no bridge and answers nothing, which
   * leaves the URL and session storage exactly as they were.
   */
  const [token, setToken] = useState(readToken);
  const baseUrl = readGateway();
  const { t } = useLocale();
  const photos = useLocalPhotos();

  useEffect(() => {
    let cancelled = false;
    void sessionFromBridge().then((session) => {
      if (cancelled || session === undefined) return;
      window.sessionStorage.setItem("cc_token", session.token);
      setToken(session.token);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Memoised: passing a fresh client into the conversation on every render would make its
  // load effect depend on a new object each time and re-run without end.
  const client = useMemo(() => new GatewayClient({ baseUrl, token, appVersion: webPackage.version }), [baseUrl, token]);

  /*
   * Whether this browser has been through the first-run screen.
   *
   * In the browser rather than on the node, deliberately: the question is whether this person has seen it, and a node
   * that answered would answer for every browser that ever connects to it.
   */
  const [onboarded, setOnboarded] = useState(() => window.localStorage.getItem("cc_onboarded") === "1");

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
  useLayoutEffect(() => {
    const anchor = welcomeOrb.current;
    if (!anchor) return;
    const observer = new ResizeObserver(() => setWelcomeSize(anchor.clientWidth));
    observer.observe(anchor);
    return () => observer.disconnect();
  }, [onboarded]);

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
  useEffect(() => {
    let cancelled = false;
    void client
      .readiness()
      .then((answer) => {
        if (!cancelled) setReadiness(answer);
      })
      .catch(() => {
        // A node that cannot answer is treated as unanswered rather than as ready: the cost of asking unnecessarily is a
        // skipped question, and the cost of not asking is a step nobody can complete.
        if (!cancelled) setReadiness({ model: false, credentials: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [onboarded, client]);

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
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (token === "") {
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
            </div>
          </div>
        </div>
      </div>
    );
  }

  // The conversation id lives in session storage, so reopening the tab resumes the same
  // conversation without introducing a session picker the user would have to learn.
  const existing = window.sessionStorage.getItem("cc_conversation") ?? undefined;

  return (
    <Conversation
      key={conversationKey}
      client={client}
      localPhotos={photos}
      // Spread rather than passing undefined: with exactOptionalPropertyTypes an optional
      // prop may be absent, but may not be explicitly undefined.
      {...(existing === undefined ? {} : { conversationId: existing })}
      onConversationReady={(conversationId) => window.sessionStorage.setItem("cc_conversation", conversationId)}
      // Remembering the conversation and forgetting it belong in the same place. Without this the
      // start screen would appear and the next reload would pull the old conversation back.
      onSessionReset={() => window.sessionStorage.removeItem("cc_conversation")}
      onOpenConversation={(conversationId) => {
        window.sessionStorage.setItem("cc_conversation", conversationId);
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
      // The orb is drawn by this host, so this host is what re-resolves it after a settings write.
      onOrbChange={refreshOrbProfile}
    />
  );
}
