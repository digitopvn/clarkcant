import { Component, type ReactElement, type ReactNode, type Ref } from "react";

import { useT } from "./i18n/locale-context.tsx";

/**
 * A widget that throws while it is drawn takes its own place with it and nothing else.
 *
 * Without a boundary React removes the whole tree: the conversation, the composer and Stop go with one renderer. Every
 * place a widget is mounted wraps it in one of these. A new `resetKey` (the widget was read again) tries it once more.
 */
export class WidgetBoundary extends Component<
  { resetKey?: unknown; fallback: (again: () => void) => ReactNode; children: ReactNode },
  { failed: boolean; resetKey: unknown }
> {
  override state = { failed: false, resetKey: this.props.resetKey };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  static getDerivedStateFromProps(props: { resetKey?: unknown }, state: { resetKey: unknown }): { failed: boolean; resetKey: unknown } | null {
    return Object.is(props.resetKey, state.resetKey) ? null : { failed: false, resetKey: props.resetKey };
  }
  override render(): ReactNode {
    return this.state.failed ? this.props.fallback(() => this.setState({ failed: false })) : this.props.children;
  }
}

/**
 * The last boundary, around the whole app: an error no widget or part caught still says what happened and what to do,
 * instead of leaving a blank page. Reloading is the one way on, since React has already taken the app down.
 */
export function AppBoundary({ children }: { children: ReactNode }): ReactElement {
  return <WidgetBoundary fallback={() => <AppFailed />}>{children}</WidgetBoundary>;
}

function AppFailed(): ReactElement {
  const t = useT();
  return (
    <main className="cc-card" role="alert" data-app-failed="true" style={{ margin: "10vh auto", maxWidth: "32rem", padding: "var(--cc-space-md)" }}>
      <p>{t("shell.appFailed.body")}</p>
      <button type="button" className="cc-action" onClick={() => window.location.reload()}>
        {t("shell.appFailed.reload")}
      </button>
    </main>
  );
}

/** What stands where a widget could not be drawn: what happened, what is kept, and what the person can do. */
export function WidgetFailed({ ref, instanceId, textAlternative, onRetry, onRemove, removeLabel }: {
  ref?: Ref<HTMLElement> | undefined;
  instanceId?: string | undefined;
  textAlternative?: string | undefined;
  onRetry: () => void;
  /** Takes the widget out of this place (an unpin, a window closed). Absent where the place belongs to the history. */
  onRemove?: (() => void) | undefined;
  removeLabel?: string | undefined;
}): ReactElement {
  const t = useT();
  return (
    <div ref={ref as Ref<HTMLDivElement> | undefined} className="cc-card cc-freshness" role="alert" data-widget-failed="true" data-widget-instance={instanceId} style={{ padding: "var(--cc-space-md)" }}>
      <p>{t("canvas.card.failed")}</p>
      {textAlternative !== undefined && textAlternative !== "" && <p>{textAlternative}</p>}
      <button type="button" className="cc-action" data-widget-retry="true" onClick={onRetry}>
        {t("canvas.card.again")}
      </button>
      {onRemove !== undefined && (
        <button type="button" className="cc-action" style={{ marginInlineStart: "var(--cc-space-xs)" }} data-widget-remove="true" onClick={onRemove}>
          {removeLabel ?? t("widgets.pins.unpin")}
        </button>
      )}
    </div>
  );
}
