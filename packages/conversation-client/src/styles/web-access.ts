/** Signing a browser in, which computer has what, and files that have not left the browser yet. */
export const WEB_ACCESS_CSS = `
@layer panels {
.cc-web-access {
  display: flex; flex-direction: column; align-items: center; gap: var(--cc-space-md);
  width: min(100%, 27rem); text-align: center;
}
.cc-web-access h1, .cc-web-access p { margin: 0; }
.cc-web-access > p { color: var(--cc-text-muted); text-wrap: pretty; }
.cc-web-access [data-web-session-ended] { color: var(--cc-text); }
.cc-web-access-command {
  padding: var(--cc-space-xs) var(--cc-space-sm); border-radius: var(--cc-radius-badge);
  background: var(--cc-elevated); border: var(--cc-line, 1px solid) var(--cc-border);
  font-size: var(--cc-text-body-sm); user-select: all; overflow-wrap: anywhere;
}
.cc-web-access-other { width: 100%; color: var(--cc-text-muted); font-size: var(--cc-text-body-sm); }
.cc-web-access-other summary { min-height: 44px; display: inline-flex; align-items: center; cursor: pointer; text-decoration: underline; text-underline-offset: 3px; }
.cc-web-access-other code { display: block; }
.cc-web-access form { display: flex; flex-direction: column; gap: var(--cc-space-sm); width: 100%; }
.cc-web-access form .cc-credential-field { text-align: start; }
/* 16px keeps a phone from zooming the page in when the field takes focus. */
.cc-web-access input { font-size: max(16px, 1em); letter-spacing: 0.06em; min-height: 44px; text-transform: uppercase; }
.cc-web-access form .cc-chip { align-items: center; justify-content: center; min-height: 44px; }
.cc-web-access form [role="alert"] { color: var(--cc-warning); text-align: start; }

.cc-language-switch {
  min-height: 44px; padding: 0 var(--cc-space-sm); border: 0; background: none; cursor: pointer;
  font: inherit; font-size: var(--cc-text-label); color: var(--cc-text-muted); text-decoration: underline; text-underline-offset: 3px;
}
.cc-language-switch:hover { color: var(--cc-text); }

.cc-browser-list { list-style: none; margin: 0; padding: 0; }
.cc-browser-list .cc-panel-row { margin-top: var(--cc-space-sm); }
.cc-machine-print, .cc-machine-field { display: grid; gap: var(--cc-space-xs); margin-top: var(--cc-space-sm); }
.cc-machine-works { overflow-wrap: anywhere; }
.cc-machine-print code, .cc-machine-code { overflow-wrap: anywhere; user-select: all; font-size: var(--cc-text-label); }
.cc-machine-code {
  padding: var(--cc-space-xs) var(--cc-space-sm); border-radius: var(--cc-radius-badge);
  background: var(--cc-elevated); border: var(--cc-line, 1px solid) var(--cc-border);
}
.cc-phone-link {
  display: flex; flex-wrap: wrap; align-items: flex-start; gap: var(--cc-space-md); margin-top: var(--cc-space-sm); padding: var(--cc-space-md);
  border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-field, 10px);
}
.cc-phone-link:focus { outline: none; }
/* White in both themes: a camera reads dark on light. */
.cc-phone-code { flex: 0 0 auto; width: min(100%, 13rem); height: auto; aspect-ratio: 1; border-radius: var(--cc-radius-badge); }
.cc-phone-link-text { flex: 1 1 14rem; min-width: 0; display: grid; justify-items: start; gap: var(--cc-space-sm); }
.cc-phone-link-text p, .cc-phone-link-text .cc-panel-row { margin: 0; }
.cc-phone-link-text > [role="status"]:empty { display: none; }
.cc-machine-allow {
  display: grid; justify-items: start; gap: var(--cc-space-sm); margin-top: var(--cc-space-sm); padding: var(--cc-space-md);
  border: var(--cc-line, 1px solid) var(--cc-border); border-radius: var(--cc-radius-field, 10px);
}
.cc-machine-allow:focus { outline: none; }
.cc-machine-allow p, .cc-machine-allow .cc-panel-row { margin: 0; }
.cc-machine-allow .cc-segmented-wrap { width: 100%; align-items: flex-start; }
.cc-machine-allow label { display: grid; gap: var(--cc-space-xs); width: 100%; }
.cc-machine-allow .cc-search-list li { flex-wrap: wrap; }
.cc-machine-allow .cc-search-list li em { overflow-wrap: anywhere; min-width: 0; }
.cc-machine-field .cc-field-input { width: 100%; min-width: 0; }
.cc-place + .cc-place { margin-top: var(--cc-space-lg); }
.cc-place h4 { margin: 0 0 var(--cc-space-xs); font-size: var(--cc-text-body-sm); font-weight: 600; }

.cc-transfer {
  display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--cc-space-xxs) var(--cc-space-sm);
  width: 100%; margin: 0; font-size: var(--cc-text-label); color: var(--cc-text-muted);
}
.cc-transfer-title { width: 100%; margin: 0; font-size: var(--cc-text-label); color: var(--cc-text); font-weight: 600; }
.cc-transfer dt { color: var(--cc-text); }
.cc-transfer dd { margin: 0; overflow-wrap: anywhere; }
.cc-tray-chip[data-attachment-state="local"] { border-style: dashed; }
.cc-tray-chip[data-attachment-state="again"] { border-color: var(--cc-warning); }
.cc-chip-text {
  flex-basis: 100%; margin: 0; max-height: 3.2em; overflow: hidden; white-space: pre-wrap; overflow-wrap: anywhere;
  font-family: var(--cc-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--cc-text-label); color: var(--cc-text-muted);
}
.cc-attachment-list .cc-chip-pick { width: auto; padding: 0 var(--cc-space-sm); font: inherit; font-size: var(--cc-text-label); color: var(--cc-text); }
.cc-reply-elsewhere { margin: 0; font-size: var(--cc-text-label); color: var(--cc-text-muted); }
}
`;
