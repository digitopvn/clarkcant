/**
 * The dashed lines from the Orb to the cards beside it.
 *
 * Drawn from where the Orb and the cards are, and redrawn when either moves. Decoration only: the cards say what they
 * are themselves, so none of it is read out or takes the pointer.
 */
import { useLayoutEffect, useState, type ReactElement } from "react";

interface Link {
  readonly key: string;
  readonly path: string;
  readonly x: number;
  readonly y: number;
}

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/**
 * The line from the Orb's side to the middle of a card's near edge. A card scrolled out of its column is followed only
 * as far as the column's edge.
 */
export function linkTo(orb: Box, card: Box, column: Box, side: "start" | "end"): Omit<Link, "key"> | undefined {
  const centre = (orb.top + orb.bottom) / 2;
  const radius = (orb.right - orb.left) / 2;
  const middle = (orb.left + orb.right) / 2;
  const toward = side === "start" ? -1 : 1;
  // Clear of the ring of bars around a speaking Orb.
  const from = { x: middle + toward * radius * 1.14, y: centre };
  const x = side === "start" ? card.right + 8 : card.left - 8;
  const top = Math.max(card.top, column.top);
  const bottom = Math.min(card.bottom, column.bottom);
  // No room between them, or nothing of the card in view: no line rather than a crossed one.
  if (bottom - top < 24 || (x - from.x) * toward < 12) return undefined;
  const y = Math.min(bottom - 16, Math.max(top + 16, centre - 40));
  const bend = Math.abs(x - from.x) * 0.45;
  return {
    path: `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} C ${(from.x + toward * bend).toFixed(1)} ${from.y.toFixed(1)} ${(x - toward * bend).toFixed(1)} ${y.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`,
    x,
    y,
  };
}

export function StageLinks({ frame, orb }: { frame: HTMLElement | null; orb: HTMLElement | null }): ReactElement | null {
  const [links, setLinks] = useState<readonly Link[]>([]);

  useLayoutEffect(() => {
    if (frame === null || orb === null || typeof ResizeObserver !== "function") return undefined;
    let waiting = 0;
    const draw = (): void => {
      waiting = 0;
      const origin = frame.getBoundingClientRect();
      const local = (element: Element): Box => {
        const box = element.getBoundingClientRect();
        return { left: box.left - origin.left, right: box.right - origin.left, top: box.top - origin.top, bottom: box.bottom - origin.top };
      };
      const next: Link[] = [];
      for (const column of frame.querySelectorAll<HTMLElement>(".cc-onstage-side")) {
        const side = column.dataset.side === "end" ? "end" : "start";
        for (const card of column.querySelectorAll<HTMLElement>(":scope > .cc-onstage-result")) {
          if (card.offsetHeight === 0) continue;
          const link = linkTo(local(orb), local(card), local(column), side);
          if (link !== undefined) next.push({ key: card.dataset.stageResult ?? String(next.length), ...link });
        }
      }
      setLinks((current) => (current.map((link) => link.path).join() === next.map((link) => link.path).join() ? current : next));
    };
    const later = (): void => {
      if (waiting === 0) waiting = requestAnimationFrame(draw);
    };
    const sizes = new ResizeObserver(later);
    const observe = (): void => {
      sizes.disconnect();
      for (const element of [frame, orb, ...frame.querySelectorAll(".cc-onstage-side, .cc-onstage-result")]) sizes.observe(element);
      later();
    };
    const children = new MutationObserver(observe);
    for (const column of frame.querySelectorAll(".cc-onstage-side")) children.observe(column, { childList: true });
    frame.addEventListener("scroll", later, true);
    observe();
    return () => {
      if (waiting !== 0) cancelAnimationFrame(waiting);
      sizes.disconnect();
      children.disconnect();
      frame.removeEventListener("scroll", later, true);
      setLinks([]);
    };
  }, [frame, orb]);

  if (links.length === 0) return null;
  return (
    <svg className="cc-onstage-links" aria-hidden="true" data-stage-links={links.length}>
      {links.map((link) => (
        <g key={link.key}>
          <path d={link.path} />
          <circle cx={link.x} cy={link.y} r="3" />
        </g>
      ))}
    </svg>
  );
}
