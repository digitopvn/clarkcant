/**
 * The coding agents: their marks and states, the view of one run, and their cards on the stage.
 *
 * Nothing here animates, so reduced motion has nothing to stop.
 */
import { agentTint } from "../agents/agent-model.ts";

export const AGENT_VIEW_CSS = `
@layer panels {
${(["claude", "codex", "agy", "other"] as const).map((kind) => `[data-agent-kind="${kind}"] { --cc-agent-tint: ${agentTint(kind)}; }`).join("\n")}
.cc-agent-mark {
  flex: none; display: inline-grid; place-items: center; width: 40px; height: 40px; border-radius: var(--cc-radius-field, 10px);
  background: color-mix(in oklab, var(--cc-agent-tint) 22%, var(--cc-card));
  border: 1px solid color-mix(in oklab, var(--cc-agent-tint) 60%, transparent);
  color: var(--cc-text); font: 700 var(--cc-text-body-sm) var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
}
.cc-agent-mark[data-small] { width: 26px; height: 26px; border-radius: 8px; font-size: var(--cc-text-label); }

.cc-agent-pill { display: inline-flex; align-items: center; gap: 6px; flex: none; padding: 3px 10px; border-radius: var(--cc-radius-pill, 999px); font-size: var(--cc-text-label); font-weight: 700; color: var(--cc-text); --cc-agent-state: var(--cc-success); background: color-mix(in oklab, var(--cc-agent-state) 12%, transparent); }
.cc-agent-pill[data-agent-state="waiting"], .cc-agent-pill[data-agent-state="stopping"] { --cc-agent-state: var(--cc-warning); }
.cc-agent-pill[data-agent-state="failed"] { --cc-agent-state: var(--cc-danger); }
.cc-agent-pill[data-agent-state="stopped"], .cc-agent-pill[data-agent-state="unknown"] { --cc-agent-state: var(--cc-text-tertiary); }
.cc-agent-pill-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--cc-agent-state, var(--cc-success)); }

.cc-agent-note { margin: 0; color: var(--cc-text-tertiary); font-size: var(--cc-text-label); font-weight: 500; }
.cc-agent-mono, .cc-agent-run code, .cc-agent-run pre { font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-mono-sm); }
.cc-agent-mono { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cc-agent-counts { flex: none; font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-mono-sm); }
.cc-agent-added { color: var(--cc-success); }
.cc-agent-removed { color: var(--cc-danger); }
.cc-agent-link { min-height: 32px; padding: 0 4px; border: 0; background: transparent; color: var(--cc-accent); font: inherit; font-size: var(--cc-text-label); font-weight: 700; cursor: pointer; }
.cc-agent-link:focus-visible, .cc-agent-back:focus-visible, .cc-agent-switch-item:focus-visible, .cc-agent-tabbar [role="tab"]:focus-visible, .cc-agent-panel:focus-visible, .cc-agent-run summary:focus-visible { outline: 2px solid var(--cc-focus); outline-offset: 2px; }

.cc-agent-found { display: flex; flex-direction: column; gap: var(--cc-space-sm); padding: var(--cc-space-md); background: var(--cc-card); border: 1px solid var(--cc-border); border-radius: var(--cc-radius-card); text-align: start; }
.cc-agent-found header { display: flex; align-items: center; justify-content: space-between; gap: var(--cc-space-sm); }
.cc-agent-found h3 { margin: 0; color: var(--cc-text-tertiary); font-size: var(--cc-text-label); font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
.cc-agent-found ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--cc-space-xs); }
.cc-agent-found li { display: flex; align-items: center; gap: var(--cc-space-sm); min-width: 0; }
.cc-agent-found-name { font-weight: 700; }
.cc-agent-found-state { margin-inline-start: auto; text-align: end; color: var(--cc-text-tertiary); font-size: var(--cc-text-label); }

.cc-agent-view { position: fixed; inset: 0; z-index: 80; display: flex; flex-direction: column; gap: var(--cc-space-md); box-sizing: border-box; padding: var(--cc-space-md) var(--cc-space-lg) var(--cc-space-lg); overflow: auto; background: var(--cc-canvas); color: var(--cc-text); text-align: start; }
.cc-agent-view-top { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-sm); }
.cc-agent-back { display: inline-flex; align-items: center; gap: 8px; min-height: 40px; padding: 0 14px; border-radius: var(--cc-radius-field, 10px); border: 1px solid var(--cc-border); background: var(--cc-card); color: inherit; font: inherit; font-weight: 700; cursor: pointer; }
.cc-agent-switch { min-width: 0; margin-inline-start: auto; }
.cc-agent-switch ul { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--cc-space-xs); }
.cc-agent-switch li { display: flex; }
.cc-agent-switch-item { display: inline-flex; align-items: center; gap: 8px; min-height: 40px; padding: 0 12px 0 8px; border-radius: var(--cc-radius-field, 10px); border: 1px solid transparent; background: transparent; color: inherit; font: inherit; }
button.cc-agent-switch-item { cursor: pointer; }
button.cc-agent-switch-item[aria-pressed="true"] { border-color: var(--cc-accent); background: var(--cc-card); }
.cc-agent-switch-name { font-weight: 700; }
.cc-agent-switch-state { color: var(--cc-text-tertiary); font-size: var(--cc-text-label); }

.cc-agent-run { flex: 1; min-height: 0; display: flex; flex-direction: column; background: var(--cc-elevated); border: 1px solid var(--cc-border); border-radius: var(--cc-radius-modal); overflow: hidden; }
.cc-agent-run-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-md); padding: var(--cc-space-md) var(--cc-space-lg); border-bottom: 1px solid var(--cc-border); }
.cc-agent-run-head > .cc-agent-mark { width: 48px; height: 48px; }
.cc-agent-run-title { flex: 1 1 320px; min-width: 0; }
.cc-agent-run-title > div { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-sm); }
.cc-agent-run-title h2 { margin: 0; font-size: var(--cc-text-heading-md); }
.cc-agent-facts { list-style: none; margin: 4px 0 0; padding: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 4px var(--cc-space-md); color: var(--cc-text-muted); font-size: var(--cc-text-label); }
.cc-agent-facts li { max-width: 34ch; }
.cc-agent-facts li.cc-agent-chip { max-width: none; padding: 2px 10px; border-radius: var(--cc-radius-pill, 999px); background: var(--cc-card); border: 1px solid var(--cc-border); }
.cc-agent-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-xs); }
.cc-agent-actions .cc-action, .cc-agent-card .cc-action { min-height: 36px; margin: 0; }
.cc-agent-actions [data-stop-work], .cc-agent-card [data-stop-work] { color: var(--cc-danger); }
@media (pointer: coarse) { .cc-agent-actions .cc-action, .cc-agent-card .cc-action { min-height: 44px; } }

.cc-agent-run-body { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(240px, 360px) minmax(0, 1fr); }
.cc-agent-assignment { min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: var(--cc-space-lg); padding: var(--cc-space-md) var(--cc-space-lg); border-inline-end: 1px solid var(--cc-border); }
.cc-agent-assignment h3 { margin: 0 0 var(--cc-space-xs); display: flex; justify-content: space-between; gap: var(--cc-space-sm); color: var(--cc-text-tertiary); font-size: var(--cc-text-label); font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
.cc-agent-assignment h3 .cc-agent-note { letter-spacing: 0; text-transform: none; }
.cc-agent-goal { margin: 0 0 var(--cc-space-xs); font-size: var(--cc-text-body-md); font-weight: 700; overflow-wrap: anywhere; }
.cc-agent-steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--cc-space-xs); }
.cc-agent-steps li { display: grid; grid-template-columns: 6ch 16px minmax(0, 1fr); gap: var(--cc-space-xs); align-items: baseline; }
.cc-agent-steps li > .cc-sr-only { grid-column: auto; }
.cc-agent-steps li[data-step-status="pending"] { color: var(--cc-text-muted); }
.cc-agent-steps li[data-step-status="in-progress"] { font-weight: 700; }
.cc-agent-time { color: var(--cc-text-tertiary); font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-mono-sm); white-space: nowrap; }
.cc-agent-step-mark { display: inline-grid; place-items: center; width: 12px; height: 12px; align-self: center; border-radius: 50%; color: var(--cc-success); font-size: var(--cc-text-label); }
[data-step-status="in-progress"] > .cc-agent-step-mark { background: var(--cc-accent); box-shadow: 0 0 0 3px color-mix(in oklab, var(--cc-accent) 25%, transparent); }
[data-step-status="pending"] > .cc-agent-step-mark { border: 1px dashed var(--cc-text-tertiary); }
.cc-agent-files { list-style: none; margin: var(--cc-space-xs) 0 0; padding: 0; display: flex; flex-direction: column; gap: var(--cc-space-xs); }
.cc-agent-files li { display: flex; align-items: center; justify-content: space-between; gap: var(--cc-space-sm); padding: 8px 12px; border: 1px solid var(--cc-border); border-radius: var(--cc-radius-field, 10px); background: var(--cc-card); }
.cc-agent-change { flex: none; min-width: 6ch; color: var(--cc-text-tertiary); font-size: var(--cc-text-label); }
.cc-agent-files li .cc-agent-mono { flex: 1; }
.cc-agent-next p { margin: 0 0 var(--cc-space-xs); }

.cc-agent-stream { min-height: 0; min-width: 0; display: flex; flex-direction: column; }
.cc-agent-tabbar { display: flex; align-items: center; justify-content: space-between; gap: var(--cc-space-sm); padding: var(--cc-space-sm) var(--cc-space-lg); }
.cc-agent-tabbar [role="tablist"] { display: flex; gap: var(--cc-space-xs); }
.cc-agent-tabbar [role="tab"] { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; padding: 0 14px; border: 0; border-radius: var(--cc-radius-field, 10px); background: transparent; color: var(--cc-text-muted); font: inherit; font-weight: 700; cursor: pointer; }
.cc-agent-tabbar [role="tab"][aria-selected="true"] { background: var(--cc-card); color: var(--cc-text); box-shadow: inset 0 0 0 1px var(--cc-border); }
.cc-agent-tab-count { color: var(--cc-text-tertiary); font-size: var(--cc-text-label); }
.cc-agent-live { display: inline-flex; align-items: center; gap: 6px; color: var(--cc-text-muted); font-size: var(--cc-text-label); }
.cc-agent-panel { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: var(--cc-space-sm); padding: 0 var(--cc-space-lg) var(--cc-space-lg); }
.cc-agent-panel > * { flex: none; }
.cc-agent-activity, .cc-agent-output { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--cc-space-sm); }
.cc-agent-activity li { display: grid; grid-template-columns: 26px minmax(0, 1fr) auto; gap: var(--cc-space-sm); align-items: start; }
.cc-agent-said { padding: var(--cc-space-sm) var(--cc-space-md); border: 1px solid var(--cc-border); border-radius: var(--cc-radius-field, 10px); background: var(--cc-card); overflow-wrap: anywhere; white-space: pre-wrap; }
.cc-agent-said q { quotes: none; }
.cc-agent-tool-mark { display: inline-grid; place-items: center; width: 26px; height: 26px; border-radius: 8px; background: var(--cc-card); color: var(--cc-text-muted); }
.cc-agent-activity li[data-status="failed"] .cc-agent-tool-mark, .cc-agent-activity li[data-status="declined"] .cc-agent-tool-mark { color: var(--cc-danger); }
.cc-agent-call { min-width: 0; }
.cc-agent-call p { margin: 3px 0 0; overflow-wrap: anywhere; }
.cc-agent-call-status { margin-inline-start: 8px; color: var(--cc-text-tertiary); font-size: var(--cc-text-label); }
.cc-agent-call summary { cursor: pointer; color: var(--cc-text-tertiary); font-size: var(--cc-text-label); min-height: 24px; }
.cc-agent-run pre { margin: var(--cc-space-xs) 0 0; max-height: 240px; overflow: auto; padding: var(--cc-space-sm) var(--cc-space-md); border: 1px solid var(--cc-border); border-radius: var(--cc-radius-field, 10px); background: var(--cc-card); white-space: pre-wrap; overflow-wrap: anywhere; }
.cc-agent-output li > p { margin: 0; }
.cc-agent-empty { display: flex; flex-direction: column; gap: var(--cc-space-md); width: min(520px, 100%); margin: 10vh auto 0; text-align: center; }

/* The cards on the stage, one per agent, and the line under the Orb that counts them. */
.cc-agent-card { display: flex; flex-direction: column; gap: var(--cc-space-sm); box-sizing: border-box; padding: var(--cc-space-md); background: var(--cc-card); border: 1px solid var(--cc-border); box-shadow: var(--cc-stage-shadow, none); }
.cc-agent-card header { display: flex; align-items: center; gap: var(--cc-space-sm); }
.cc-agent-card-name { flex: 1; min-width: 0; }
.cc-agent-card-name h3 { margin: 0; font-size: var(--cc-text-body-md); font-weight: 700; }
.cc-agent-card-name p { margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--cc-text-tertiary); font: var(--cc-text-mono-sm) var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); }
.cc-agent-card-goal { margin: 0; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; font-weight: 700; }
.cc-agent-card-work { list-style: none; margin: 0; padding: var(--cc-space-sm); display: flex; flex-direction: column; gap: 6px; border: 1px solid var(--cc-border); border-radius: var(--cc-radius-field, 10px); color: var(--cc-text-muted); font-size: var(--cc-text-label); }
.cc-agent-card-work li { display: flex; align-items: center; gap: var(--cc-space-xs); min-width: 0; }
.cc-agent-card-work li[data-step-status="in-progress"] { color: var(--cc-text); font-weight: 600; }
.cc-agent-card-work .cc-agent-counts { margin-inline-start: auto; }
.cc-agent-card .cc-agent-words { margin: 0; }
.cc-agent-card-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--cc-space-xs); }
.cc-agent-card-actions [data-stop-work] { margin-inline-start: auto; }
.cc-agent-found-slot { flex: none; }
/* Clear of the Orb's orbit, which is drawn past the Orb's own box. */
.cc-agent-coordination { display: flex; flex-direction: column; align-items: center; gap: 6px; max-width: 552px; margin-top: var(--cc-space-lg); text-align: center; }
.cc-agent-eyebrow { margin: 0; color: var(--cc-text-tertiary); font-size: var(--cc-text-label); font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
.cc-agent-headline { margin: 0; font-size: var(--cc-text-heading-md); font-weight: 700; letter-spacing: -0.02em; }
.cc-agent-chain { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: var(--cc-space-xs); }
.cc-agent-chain li { display: inline-flex; align-items: center; gap: 6px; padding: 3px 12px 3px 4px; border-radius: var(--cc-radius-pill, 999px); border: 1px solid var(--cc-border); background: var(--cc-card); font-size: var(--cc-text-label); font-weight: 600; }
.cc-agent-chain li.cc-agent-chain-then { padding: 0; border: 0; background: transparent; color: var(--cc-text-tertiary); }
.cc-shell[data-stage-chat="open"] .cc-agent-coordination > :not(button) { display: none; }

@media (max-width: 800px) {
  .cc-agent-view { padding: var(--cc-space-sm); }
  .cc-agent-run { flex: none; overflow: visible; }
  .cc-agent-run-body { grid-template-columns: minmax(0, 1fr); }
  .cc-agent-assignment { overflow: visible; border-inline-end: 0; border-bottom: 1px solid var(--cc-border); }
  .cc-agent-panel { overflow: visible; }
  .cc-agent-switch { margin-inline-start: 0; }
  .cc-agent-switch ul { justify-content: flex-start; }
}
}
`;
