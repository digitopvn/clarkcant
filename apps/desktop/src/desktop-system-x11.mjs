/**
 * What an X11 server says about its windows and about who holds the selected text.
 *
 * The stacking order is read from the server's own window tree rather than from the window manager's client list, because
 * menus, tooltips and other unmanaged windows are only in the tree and can cover a window just as well.
 */

/** How deep a client window can sit below the frame its window manager put around it. */
const FRAME_DEPTH = 3;
const MAX_TOP_LEVEL = 512;

/**
 * Every visible window front to back, the monitors and the active window, in screen pixels.
 *
 * @param {import("./x11-client.mjs").X11Look} x
 */
export async function readX11Inventory(x) {
  const [children, monitors, active] = await Promise.all([x.children(x.root), x.monitors(), x.number(x.root, "_NET_ACTIVE_WINDOW")]);
  if (children.length > MAX_TOP_LEVEL) return undefined;
  const windows = await Promise.all(
    children
      .reverse()
      // The compositor's own overlay belongs to the server and covers the whole screen without hiding anything.
      .filter((window) => !x.serverOwned(window))
      .map(async (frame) => {
        if (!(await x.visible(frame))) return undefined;
        const outer = await x.place(frame);
        if (outer === undefined) return undefined;
        const client = (await clientInside(x, frame, 0)) ?? frame;
        const bounds = client === frame ? outer : await x.place(client);
        if (bounds === undefined) return undefined;
        const [pid, app, title] = await Promise.all([x.number(client, "_NET_WM_PID"), appName(x, client), windowTitle(x, client)]);
        return {
          id: String(client),
          pid,
          connection: x.clientOf(client),
          app,
          title,
          bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
          // The tree gives the drawn area; the border around it covers what is below just the same.
          frame: {
            x: outer.x - outer.border,
            y: outer.y - outer.border,
            width: outer.width + 2 * outer.border,
            height: outer.height + 2 * outer.border,
          },
          minimized: false,
        };
      }),
  );
  const front = active === undefined || active === 0 ? undefined : String(active);
  return { plane: /** @type {const} */ ("px"), windows: windows.filter((window) => window !== undefined), monitors, front };
}

/** The window an app made, inside whatever frame the window manager put around it. A managed window carries `WM_STATE`. */
async function clientInside(x, window, depth) {
  if ((await x.property(window, "WM_STATE")) !== undefined) return window;
  if (depth >= FRAME_DEPTH) return undefined;
  for (const child of (await x.children(window)).reverse()) {
    const found = await clientInside(x, child, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

async function appName(x, window) {
  // `WM_CLASS` is an instance and a class name, each ended by a zero byte. The class is the app's.
  const [instance = "", name = ""] = ((await x.property(window, "WM_CLASS"))?.value.toString("utf8") ?? "").split("\0");
  return (name || instance).slice(0, 200);
}

async function windowTitle(x, window) {
  const found = (await x.property(window, "_NET_WM_NAME")) ?? (await x.property(window, "WM_NAME"));
  return (found?.value.toString("utf8") ?? "").replaceAll("\0", " ").slice(0, 300);
}

/** The connection that holds the selected text, or nothing. Asking who does not read what. */
export async function selectedTextOwner(x) {
  const owner = await x.selectionOwner("PRIMARY");
  return owner === 0 ? undefined : x.clientOf(owner);
}
