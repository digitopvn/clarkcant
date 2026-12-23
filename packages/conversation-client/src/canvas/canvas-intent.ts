import type { AppIntent, AppIntentKind } from "@clarkcant/contracts";

export type CanvasIntentKind = Extract<AppIntentKind, `canvas.${string}`>;

/** An app intent the canvas carries out, whichever way it was asked for: typed, spoken, clicked or by the agent. */
export type CanvasIntent = AppIntent & { kind: CanvasIntentKind };
