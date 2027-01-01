import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { PinnedLiveSurface, type PinnedLiveSurfaceProps } from "../DesktopSurfaces.tsx";
import { WidgetBoundary, WidgetFailed } from "../widget-boundary.tsx";

/**
 * One mounted copy of each live widget, whichever view shows it.
 *
 * A live widget holds a lease on the node and, when it runs in its own frame, a document that loses everything not yet
 * saved when it is loaded again. So the chat and the canvas do not each mount one: both leave a slot for it, and the one
 * mounted copy stands in whichever slot is in front. Going from one view to the other moves its element, so the widget
 * neither starts again nor asks for a second lease, and an answer half typed into it is still there.
 */

type LiveView = "chat" | "canvas";
/** The canvas lies over the conversation, so while both have a place for a widget it is on the canvas. */
const FRONT: readonly LiveView[] = ["canvas", "chat"];

type SurfaceProps = Omit<PinnedLiveSurfaceProps, "displayMode">;

interface Entry {
  key: string;
  host: HTMLDivElement;
  slots: Map<LiveView, { element: HTMLElement; props: SurfaceProps }>;
  props: SurfaceProps;
}

export interface LiveSurfaces {
  subscribe: (listener: () => void) => () => void;
  /** The same array until a widget comes, goes or is given something new to show. */
  entries: () => readonly { key: string; host: HTMLDivElement; props: SurfaceProps }[];
  fill: (view: LiveView, element: HTMLElement, props: SurfaceProps) => void;
  empty: (view: LiveView, props: Pick<SurfaceProps, "conversationId" | "instanceId">) => void;
}

const keyOf = ({ conversationId, instanceId }: Pick<SurfaceProps, "conversationId" | "instanceId">): string => `${conversationId}/${instanceId}`;

/**
 * Put an element somewhere else in the page without unloading what is in it.
 *
 * `moveBefore` keeps a frame's document running. A browser without it loads the frame again, and the widget comes back
 * with what it had saved.
 */
function move(host: HTMLElement, into: HTMLElement): void {
  if (host.parentNode === into) return;
  const parent = into as HTMLElement & { moveBefore?: (node: Node, before: Node | null) => void };
  if (parent.moveBefore !== undefined && host.isConnected && into.isConnected) {
    try {
      parent.moveBefore(host, null);
      return;
    } catch {
      // The two are not in one document: an ordinary move is all there is.
    }
  }
  into.append(host);
}

const same = (a: SurfaceProps, b: SurfaceProps): boolean => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof SurfaceProps>;
  return [...keys].every((key) => Object.is(a[key], b[key]));
};

export function createLiveSurfaces(): LiveSurfaces {
  const held = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let list: readonly Entry[] = [];

  const publish = (): void => {
    list = [...held.values()].map((entry) => ({ ...entry }));
    for (const listener of [...listeners]) listener();
  };

  function settle(entry: Entry): void {
    const front = FRONT.find((view) => entry.slots.has(view));
    const slot = front === undefined ? undefined : entry.slots.get(front);
    if (slot === undefined) return;
    if (entry.host.parentElement !== slot.element) {
      const from = entry.host.parentElement;
      // What is left behind keeps its height, so the conversation is not a different length when the widget is back.
      if (from !== null && [...entry.slots.values()].some((other) => other.element === from)) from.style.minHeight = `${String(from.offsetHeight)}px`;
      move(entry.host, slot.element);
      slot.element.style.minHeight = "";
    }
    if (!same(entry.props, slot.props)) {
      entry.props = slot.props;
      publish();
    }
  }

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    entries: () => list,
    fill: (view, element, props) => {
      const key = keyOf(props);
      let entry = held.get(key);
      const fresh = entry === undefined;
      if (entry === undefined) {
        const host = element.ownerDocument.createElement("div");
        host.className = "cc-live-host";
        entry = { key, host, slots: new Map(), props };
        held.set(key, entry);
      }
      entry.slots.set(view, { element, props });
      settle(entry);
      if (fresh) publish();
    },
    empty: (view, props) => {
      const key = keyOf(props);
      const entry = held.get(key);
      if (entry === undefined) return;
      entry.slots.delete(view);
      if (entry.slots.size > 0) {
        settle(entry);
        return;
      }
      // The slot may only be on its way to another place in the same view: a widget nobody has taken by then is let go.
      queueMicrotask(() => {
        if (entry.slots.size > 0 || held.get(key) !== entry) return;
        held.delete(key);
        publish();
        entry.host.remove();
      });
    },
  };
}

const LiveSurfacesContext = createContext<LiveSurfaces | undefined>(undefined);

/** Draws each live widget once, in the host its slots pass between them. Wrap the views that share widgets in it. */
export function LiveSurfacesProvider({ children }: { children: ReactNode }): ReactElement {
  const [surfaces] = useState(createLiveSurfaces);
  return (
    <LiveSurfacesContext.Provider value={surfaces}>
      {children}
      <LiveSurfacesOutlet surfaces={surfaces} />
    </LiveSurfacesContext.Provider>
  );
}

function LiveSurfacesOutlet({ surfaces }: { surfaces: LiveSurfaces }): ReactElement {
  const entries = useSyncExternalStore(surfaces.subscribe, surfaces.entries, surfaces.entries);
  return <>{entries.map((entry) => createPortal(<GuardedLiveSurface {...entry.props} />, entry.host, entry.key))}</>;
}

/** The mounted live widget, kept to its own place if it throws. Trying again mounts it anew, which reads it again. */
function GuardedLiveSurface(props: SurfaceProps): ReactElement {
  return (
    <WidgetBoundary fallback={(again) => <WidgetFailed instanceId={props.instanceId} onRetry={again} onRemove={props.onClose} />}>
      <PinnedLiveSurface {...props} displayMode="expanded" />
    </WidgetBoundary>
  );
}

/** Where a view shows a live widget. Outside a `LiveSurfacesProvider` the widget is simply mounted here. */
export function LiveSlot({ view, ...props }: SurfaceProps & { view: LiveView }): ReactElement {
  const surfaces = useContext(LiveSurfacesContext);
  return surfaces === undefined ? <GuardedLiveSurface {...props} /> : <SharedSlot surfaces={surfaces} view={view} props={props} />;
}

function SharedSlot({ surfaces, view, props }: { surfaces: LiveSurfaces; view: LiveView; props: SurfaceProps }): ReactElement {
  const element = useRef<HTMLDivElement>(null);
  const { conversationId, instanceId } = props;
  // The closing control's own function is new on every render; the widget only has to call the newest one.
  const close = useRef(props.onClose);
  const closes = props.onClose !== undefined;
  const [onClose] = useState(() => () => close.current?.());
  useEffect(() => {
    close.current = props.onClose;
  });
  useLayoutEffect(() => {
    if (element.current === null) return;
    const { onClose: _own, ...rest } = props;
    surfaces.fill(view, element.current, closes ? { ...rest, onClose } : rest);
  });
  useLayoutEffect(() => () => surfaces.empty(view, { conversationId, instanceId }), [surfaces, view, conversationId, instanceId]);
  return <div ref={element} className="cc-live-slot" data-live-slot={view} />;
}
