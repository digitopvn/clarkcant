import type { ReactElement } from "react";

import type { SceneItemLook } from "@clarkcant/contracts";

const LOOKS: Readonly<Record<SceneItemLook, string>> = {
  image: "M4 5h16v14H4zM4 16l4.5-4.5 4 4L16 12l4 4M9 9.2h.01",
  video: "M4 6h16v12H4zM10 9.5v5l4.5-2.5z",
  audio: "M5 10v4M9 7v10M13 4v16M17 8v8M21 11v2",
  document: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6",
  chart: "M4 4v16h16M8 16v-4M12 16V8M16 16v-6",
  table: "M4 5h16v14H4zM4 10h16M4 14.5h16M10 5v14",
  calendar: "M4 6h16v14H4zM4 10.5h16M8 3.5V8M16 3.5V8",
  map: "M9 4 4 6v14l5-2 6 2 5-2V4l-5 2zM9 4v14M15 6v14",
  board: "M4 4h16v16H4zM9.3 4v16M14.7 4v16",
  form: "M5 4h14v16H5zM8 8.5h8M8 13h8M8 17h4",
  list: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
  diagram: "M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4",
  timeline: "M4 12h16M7 9v6M12 7v10M17 9v6",
  code: "M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16",
  app: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  card: "M4 6h16v12H4zM7.5 10h9M7.5 14h5",
  note: "M5 4h14v11l-5 5H5zM14 20v-5h5M8.5 9h7M8.5 12.5h4",
  conversation: "M4 5h16v11H11l-4.5 4V16H4z",
  task: "M4 4h16v16H4zM8 12.2l2.8 2.8L16 9.5",
  work: "M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.9 2.9M15.5 15.5l2.9 2.9M5.6 18.4l2.9-2.9M15.5 8.5l2.9-2.9",
  file: "M6 3h8l4 4v14H6zM14 3v4h4",
};

const SIGNS = {
  add: "M12 5v14M5 12h14",
  back: "M14.5 6l-6 6 6 6",
  beside: "M4 5h16v14H4zM10 5v14",
  close: "M6 6l12 12M18 6L6 18",
  expand: "M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7",
  fit: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  folded: "M9.5 6l6 6-6 6",
  unfolded: "M6 9.5l6 6 6-6",
  group: "M4 4h9v9H4zM11 16v4h9v-9h-4",
  lasso: "M4 4h3M10.5 4h3M17 4h3v3M20 10.5v3M20 17v3h-3M13.5 20h-3M7 20H4v-3M4 13.5v-3M4 7V4",
  list: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
  map: "M4 4h6v7H4zM14 4h6v4h-6zM14 12h6v8h-6zM4 15h6v5H4z",
  minus: "M5 12h14",
  more: "M4.7 12a.8.8 0 1 0 1.6 0 .8.8 0 1 0-1.6 0M11.2 12a.8.8 0 1 0 1.6 0 .8.8 0 1 0-1.6 0M17.7 12a.8.8 0 1 0 1.6 0 .8.8 0 1 0-1.6 0",
  note: "M5 4h14v10l-5 5H5zM19 14h-5v5M8.5 8.5h7M8.5 12h4",
  number: "M9.5 4L7.5 20M16.5 4l-2 16M4.5 9h16M3.5 15h16",
  pin: "M9 4h6l-1 6 3.5 3.5h-11L10 10zM12 13.5V20",
  remove: "M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13M10.5 11v5M13.5 11v5",
  search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.3 15.3L20 20",
  tidy: "M4 5h7v6H4zM15 5h5v6h-5zM4 15h5v5H4zM13 15h7v5h-7z",
  undo: "M9 6L4.5 10.5 9 15M4.5 10.5H14a5 5 0 0 1 0 10h-3",
  redo: "M15 6l4.5 4.5L15 15M19.5 10.5H10a5 5 0 0 0 0 10h3",
  warn: "M12 4L2.8 20h18.4zM12 10.5v4M12 17.3h.01",
} as const;
export type CanvasSign = keyof typeof SIGNS;

function Stroke({ d, size }: { d: string; size: number }): ReactElement {
  return (
    <svg className="cc-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/** What kind of thing an item is. Its name says the same in words beside it, so the picture is never the only sign. */
export const LookIcon = ({ look, size = 16 }: { look: SceneItemLook; size?: number }): ReactElement => <Stroke d={LOOKS[look]} size={size} />;
export const SignIcon = ({ sign, size = 16 }: { sign: CanvasSign; size?: number }): ReactElement => <Stroke d={SIGNS[sign]} size={size} />;
