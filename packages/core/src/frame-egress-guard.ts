/**
 * The script that runs before a frame's own code, taking away what its policy cannot limit.
 *
 * WebRTC is the case: browsers apply no content security policy to it (`webrtc` is an unrecognised directive in
 * Chromium), so a peer connection reaches the network past `connect-src`. The constructors are removed from the frame's
 * window, and nested frames are removed as they appear, because each is a new window with its own constructors.
 *
 * Best effort, not a boundary. The guard shares the realm with the code it limits, and a way around it that this does
 * not cover may exist. Whatever a frame is given should be treated as something it could send.
 */

export const FRAME_EGRESS_GUARD = `(() => {
  "use strict";
  const take = (owner, name, value) => {
    if (name in owner) Object.defineProperty(owner, name, { value, writable: false, configurable: false });
  };
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection", "RTCIceTransport", "RTCIceGatherer"]) {
    take(window, name, undefined);
  }
  const nested = "iframe,frame,object,embed,fencedframe";
  const drop = (node) => {
    if (node.nodeType === 1 && node.matches(nested)) return node.remove();
    if (node.querySelectorAll !== undefined) for (const found of node.querySelectorAll(nested)) found.remove();
  };
  const observer = new MutationObserver((records) => {
    for (const record of records) record.addedNodes.forEach(drop);
  });
  const watch = (root) => {
    observer.observe(root, { childList: true, subtree: true });
    drop(root);
  };
  watch(document);
  const attach = Element.prototype.attachShadow;
  take(Element.prototype, "attachShadow", function (init) {
    // A clonable shadow tree would be copied without passing here.
    const root = attach.call(this, { ...init, clonable: false });
    watch(root);
    return root;
  });
  // These parse text into shadow trees this cannot see into.
  take(Element.prototype, "setHTMLUnsafe", undefined);
  take(ShadowRoot.prototype, "setHTMLUnsafe", undefined);
  take(Document, "parseHTMLUnsafe", undefined);
  take(Document.prototype, "open", undefined);
  take(Document.prototype, "write", undefined);
  take(Document.prototype, "writeln", undefined);
})();`;

/** Where a document's own content begins: past its doctype, so adding a script does not turn on quirks mode. */
function afterDoctype(html: string): number {
  let at = 0;
  for (;;) {
    while (/[\s\uFEFF]/u.test(html.charAt(at))) at += 1;
    if (!html.startsWith("<!--", at)) break;
    const close = html.indexOf("-->", at + 4);
    if (close === -1) return 0;
    at = close + 3;
  }
  if (html.slice(at, at + 9).toLowerCase() !== "<!doctype") return 0;
  const end = html.indexOf(">", at + 9);
  return end === -1 ? 0 : end + 1;
}

/**
 * `html` with the guard as its first script. A shadow tree the parser would build from the markup is kept as plain
 * markup, because the guard cannot see into one.
 */
export function guardedDocument(html: string, attributes = ""): string {
  const plain = html.replace(/shadowrootmode(?=\s*=)/giu, "data-shadowrootmode");
  const at = afterDoctype(plain);
  return `${plain.slice(0, at)}<script${attributes}>${FRAME_EGRESS_GUARD}</script>${plain.slice(at)}`;
}
