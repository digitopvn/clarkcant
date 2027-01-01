/**
 * The dev host's stand-in for the node's widget state.
 *
 * A widget's `state.update` resolves only when a host answers, so a dev host that did not answer left every save
 * hanging. This answers with the node's own rules (read-only, the revision, `stateSchema`, the size limit) over memory
 * that lasts as long as the dev host process, so a reload shows what was saved and a restart starts empty.
 */
import { WIDGET_STATE_MAX_BYTES, durableState, validateStateAgainstSchema, type WidgetDefinition } from "@clarkcant/contracts";

export type DevStateRules = Pick<WidgetDefinition, "stateSchema" | "ephemeralStateKeys">;

export interface DevStateAnswer {
  state: Record<string, unknown>;
  revision: number;
  refused?: { code: string; message: string };
}

export function createDevStateStore(input: { rules: () => DevStateRules; readOnly: () => boolean }) {
  let saved: Record<string, unknown> = {};
  let revision = 0;

  return {
    /** What a newly loaded frame is initialized with. View-state keys are never kept, as on a node. */
    current: (): DevStateAnswer => ({ state: saved, revision }),
    update(expectedRevision: number, patch: Record<string, unknown>): DevStateAnswer {
      const refuse = (code: string, message: string): DevStateAnswer => ({ state: saved, revision, refused: { code, message } });
      if (input.readOnly()) return refuse("STATE_READ_ONLY", "the dev host's read-only control is on, so nothing is written");
      if (expectedRevision !== revision) {
        return refuse(
          "STATE_REVISION_STALE",
          `the write was planned at revision ${String(expectedRevision)}; the saved state is at ${String(revision)}`,
        );
      }
      const rules = input.rules();
      const view = Object.fromEntries(Object.entries(patch).filter(([key]) => rules.ephemeralStateKeys?.includes(key) === true));
      // Only view state: nothing kept changes, so the revision stays where it is.
      if (Object.keys(patch).length > 0 && Object.keys(view).length === Object.keys(patch).length) {
        return { state: { ...saved, ...view }, revision };
      }
      const next = durableState(rules, { ...saved, ...patch });
      const validation = validateStateAgainstSchema(rules.stateSchema, next);
      if (!validation.ok) {
        return refuse("STATE_SCHEMA_INVALID", `the state does not match the widget's stateSchema: ${validation.problems.join("; ")}`);
      }
      const bytes = new TextEncoder().encode(JSON.stringify(next)).length;
      if (bytes > WIDGET_STATE_MAX_BYTES) {
        return refuse("STATE_TOO_LARGE", `the state is ${String(bytes)} bytes; a widget may store at most ${String(WIDGET_STATE_MAX_BYTES)}`);
      }
      saved = next;
      revision += 1;
      return { state: { ...saved, ...view }, revision };
    },
  };
}
