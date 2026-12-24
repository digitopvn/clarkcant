/**
 * Preload bridge.
 *
 * CommonJS, and it has to be: a sandboxed preload script cannot be an ES module. The sandbox is
 * what removes Node primitives from the renderer, so the trade goes the right way round — the
 * bridge gives up ESM syntax in exchange for keeping the sandbox. Loading this file as `.mjs`
 * produces a bridge that never appears, which is why `electron . --smoke-test` asserts that
 * `window.clarkcant` exists rather than assuming the file loaded.
 *
 * Named methods only. There is deliberately no `invoke(channel, ...args)` passthrough: a generic
 * bridge would expose every channel to any script running in the renderer, which makes the main
 * process's channel allowlist decorative.
 */

const { contextBridge, ipcRenderer, webUtils } = require("electron");

const bridge = {
  openExternal(url) {
    return ipcRenderer.invoke("desktop:openExternal", url);
  },
  notify(input) {
    return ipcRenderer.invoke("desktop:notify", input);
  },
  /**
   * Told when the person clicks an OS notification the shell showed, so the renderer that is actually
   * displaying the conversation can open the inbox through its own `inbox.open` intent, on the notice or
   * waiting item the notification was about (`{ target }`, which the main process already checked).
   *
   * A named subscription rather than a generic `on(channel)`, for the same reason `onWidgetReattached` is one.
   * Returns the unsubscribe: the polling hook that calls this remounts on every client change, and an
   * `ipcRenderer.on` this preload never removes would pile up one live listener per remount, each still firing
   * its now-stale closure on every future click.
   */
  onNotificationClicked(callback) {
    // Only a string target is passed on: the payload is copied, never handed over as the IPC event's own object.
    const listener = (_event, payload) =>
      callback(typeof payload?.target === "string" ? { target: payload.target } : {});
    ipcRenderer.on("desktop:notificationClicked", listener);
    return () => ipcRenderer.removeListener("desktop:notificationClicked", listener);
  },
  /** Opens the OS directory dialog. Answers with the chosen path, or `canceled` when dismissed. */
  pickDirectory(input) {
    return ipcRenderer.invoke("desktop:pickDirectory", input);
  },
  /**
   * Opens the OS file dialog for a widget's pick. Answers with the file's bare name, type, bytes and an opaque
   * handle — never its path — or `canceled`.
   */
  pickFile(input) {
    return ipcRenderer.invoke("desktop:pickFile", input);
  },
  /** Save exported bytes: Save As, or back over a picked file named by its handle. Answers whether it was saved. */
  saveFile(input) {
    return ipcRenderer.invoke("desktop:saveFile", input);
  },
  requestCredential(input) {
    return ipcRenderer.invoke("desktop:requestCredential", input);
  },
  setKeepRunningOnWindowClose(keep) {
    return ipcRenderer.invoke("desktop:setKeepRunning", keep);
  },
  status() {
    return ipcRenderer.invoke("desktop:getStatus");
  },
  /**
   * The node this window belongs to, or a refusal saying why there is none.
   *
   * The token comes through here rather than through the window's URL, where it would end up in history and
   * in the address bar, and rather than through the command line, where it would end up in a process list.
   */
  getSession() {
    return ipcRenderer.invoke("desktop:getSession");
  },
  /**
   * Move a widget instance into its own window.
   *
   * The widget's composition travels with the request because the shell already has it, and the host decides
   * whether it may: the window that opens receives that composition and no credential, so it can draw the
   * instance without being able to read the conversation it came from.
   */
  detachWidget(input) {
    return ipcRenderer.invoke("desktop:detachWidget", input);
  },
  /** Hand the instance back, closing its window. */
  attachWidget() {
    return ipcRenderer.invoke("desktop:attachWidget");
  },
  updateAppearance(snapshot) {
    return ipcRenderer.invoke("desktop:updateAppearance", snapshot);
  },
  /**
   * Told when a detached window closes, so the shell can take the instance back.
   *
   * A named subscription rather than a generic `on(channel)`: a generic listener would hand the renderer every
   * channel the main process can push, which is the same mistake as a generic `invoke`.
   */
  onWidgetReattached(callback) {
    // Returns the unsubscribe: the pinned surface that listens remounts, and a listener never removed would keep
    // re-claiming the lease for a surface that is gone.
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("desktop:widgetReattached", listener);
    return () => ipcRenderer.removeListener("desktop:widgetReattached", listener);
  },
  /**
   * Told when a widget in a detached window attached a file to the conversation, so the chip appears in the composer
   * where the person decides whether to send it. Carries the conversation it belongs to and the attachment's reference.
   */
  onArtifactAttached(callback) {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("desktop:artifactAttached", listener);
    return () => ipcRenderer.removeListener("desktop:artifactAttached", listener);
  },
  /** Say the installed packages changed, so a detached widget window re-reads the frame it runs. */
  notifyPackagesChanged() {
    return ipcRenderer.invoke("desktop:notifyPackagesChanged");
  },
  /**
   * Hand Clark's perform for the detached instance to the host: the `widget-perform` request as the node sent it. The
   * host pushes it to the detached window and reports what its frame answered; a refusal means nothing was pushed.
   */
  forwardWidgetPerform(request) {
    return ipcRenderer.invoke("desktop:forwardWidgetPerform", request);
  },
  /**
   * Shrink the window to the voice bar, grow it back, or pin it above other windows.
   *
   * Answers with the bounds and the pin state the window actually has afterwards, not with what was asked for,
   * because the operating system may clamp either one.
   */
  setCompactMode(input) {
    return ipcRenderer.invoke("desktop:setCompactMode", input);
  },
  /**
   * The window's named modes: normal, expanded, compact, orb.
   *
   * A mode rather than pixel numbers, because bounds live in the main process: a renderer that could ask for
   * arbitrary geometry could ask for a window off the edge of the screen or larger than the display, and the
   * work-area arithmetic that prevents that is on the other side of this boundary.
   */
  setWindowMode(mode) {
    return ipcRenderer.invoke("desktop:setWindowMode", mode);
  },
  /** Resize to one of the named presets, leaving the mode alone. */
  resizeWindowPreset(name) {
    return ipcRenderer.invoke("desktop:resizeWindowPreset", name);
  },
  /** Return the window to the size and place it had before it was collapsed. */
  restoreWindow() {
    return ipcRenderer.invoke("desktop:restoreWindow");
  },
  /** Send the window to the dock or taskbar. Answers with what the window reports afterwards. */
  minimizeWindow() {
    return ipcRenderer.invoke("desktop:minimizeWindow");
  },
  /** Take the whole screen (`true`) or give it back (`false`). Answers once the window has settled. */
  setFullScreen(value) {
    return ipcRenderer.invoke("desktop:setFullScreen", value);
  },
  /**
   * Told whenever the window enters or leaves full screen, or is minimized or restored, including by the OS.
   *
   * Answers with an unsubscribe function, so a component that mounts twice does not leave a listener behind.
   */
  onWindowStateChanged(callback) {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("desktop:windowStateChanged", listener);
    return () => ipcRenderer.removeListener("desktop:windowStateChanged", listener);
  },
  /**
   * Told when the screen locks or the computer sleeps, and when that is over (`{ version, away }`), so the page can let
   * the microphone and Clark's voice go. Returns the unsubscribe.
   */
  onAway(callback) {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("desktop:away", listener);
    return () => ipcRenderer.removeListener("desktop:away", listener);
  },
  /** Close the window, as the title bar's close button would. */
  closeWindow() {
    return ipcRenderer.invoke("desktop:closeWindow");
  },
  /** Bring the window forward, for a request that came from voice or from another surface. */
  focusWindow() {
    return ipcRenderer.invoke("desktop:focusWindow");
  },
  /** Clark on another computer, each in a window of its own that this bridge does not reach into. */
  otherHomes: {
    list: () => ipcRenderer.invoke("desktop:otherHomes"),
    /** `{ address, locale }`. The address may be a sign-in link: the code in it is used and not kept. */
    open: (input) => ipcRenderer.invoke("desktop:openOtherHome", input),
    /** Drop an address and everything its window kept, sign-in included. */
    forget: (origin) => ipcRenderer.invoke("desktop:forgetOtherHome", origin),
  },
  /**
   * What the person points at outside this window: their selection, files, screenshots and a rectangle of the screen.
   *
   * Everything comes back as a handle with a short life and a description without a path. The answers have the shapes of
   * `packages/contracts/src/desktop-context.ts`.
   */
  desktopContext: {
    status: (input) => ipcRenderer.invoke("desktop:contextStatus", input),
    setGrant: (grant, on) => ipcRenderer.invoke("desktop:contextSetGrant", { grant, on }),
    setShortcut: (on) => ipcRenderer.invoke("desktop:contextSetShortcut", on),
    setExcludedApps: (names) => ipcRenderer.invoke("desktop:contextSetExcludedApps", names),
    chooseScreenshotFolder: () => ipcRenderer.invoke("desktop:contextChooseScreenshotFolder"),
    forgetScreenshotFolder: () => ipcRenderer.invoke("desktop:contextForgetScreenshotFolder"),
    items: () => ipcRenderer.invoke("desktop:contextItems"),
    collectSelection: () => ipcRenderer.invoke("desktop:contextCollectSelection"),
    pickFiles: () => ipcRenderer.invoke("desktop:contextPickFiles"),
    recentScreenshots: (count) => ipcRenderer.invoke("desktop:contextRecentScreenshots", count),
    /**
     * Files dropped or pasted into the page. Only a `File` the system handed over has a path, so a page cannot name one:
     * a `File` it made itself, or a picture that is only in the clipboard, goes on as an empty name and is refused there.
     */
    adoptFiles: (files) =>
      ipcRenderer.invoke("desktop:contextAdoptFiles", Array.from(files, pathOf)),
    preview: (handle) => ipcRenderer.invoke("desktop:contextPreview", handle),
    attach: (handle) => ipcRenderer.invoke("desktop:contextAttach", handle),
    save: (handle) => ipcRenderer.invoke("desktop:contextSave", handle),
    release: (handle) => ipcRenderer.invoke("desktop:contextRelease", handle),
    targets: () => ipcRenderer.invoke("desktop:contextTargets"),
    captureRegion: (request) => ipcRenderer.invoke("desktop:contextCaptureRegion", request),
    pickRegion: (shotId) => ipcRenderer.invoke("desktop:contextPickRegion", shotId),
    stop: () => ipcRenderer.invoke("desktop:contextStop"),
    /** Told what the summon key brought in, or why nothing came. Returns the unsubscribe. */
    onCollected(callback) {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on("desktop:contextCollected", listener);
      return () => ipcRenderer.removeListener("desktop:contextCollected", listener);
    },
    /** Told when a grant, a capability or a running capture changes. Returns the unsubscribe. */
    onChanged(callback) {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on("desktop:contextChanged", listener);
      return () => ipcRenderer.removeListener("desktop:contextChanged", listener);
    },
  },
};

function pathOf(file) {
  try {
    return webUtils.getPathForFile(file);
  } catch {
    return "";
  }
}

contextBridge.exposeInMainWorld("clarkcant", bridge);
