/** Reads for the one composition in a detached window. All authority comes from the node's current live view. */
import { detachedComposition, widgetPath } from "./detached-window.mjs";

// Room for a full presentation bundle, spec and live state. Image limits match the runtime's import path.
const MAX_LIVE_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const refused = (code, reason) => ({ ok: false, code, refused: reason });
const missing = () => refused("IMAGE_UNAVAILABLE", "the picture is unavailable in this composition");
const invalid = () => refused("COMPOSITION_UNAVAILABLE", "the current composition could not be read");
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const revision = (value) => Number.isSafeInteger(value) && value >= 0;

/** A composition's instance id lives in its spec. The route also echoes the conversation, which stays in the host. */
async function currentComposition(open, call, isCurrent) {
  const shown = open.bootstrap.live;
  if (shown?.kind !== "composition" || shown.spec?.instanceId !== open.instanceId ||
      typeof shown.compositionId !== "string" || !shown.compositionId) return undefined;
  const result = await call(widgetPath(open, "/live"), { method: "GET", maxResponseBytes: MAX_LIVE_BYTES });
  if (!isCurrent() || !result.ok) return undefined;
  const live = result.body;
  if (live?.kind !== "composition" || live.conversationId !== open.conversationId ||
      live.spec?.instanceId !== open.instanceId || live.compositionId !== shown.compositionId ||
      live.spec.compositionId !== live.compositionId || live.readOnly !== false ||
      !revision(live.revision) || live.revision < open.bootstrap.live.revision || !revision(live.stateRevision) ||
      !record(live.state) || !record(live.availability) || !Array.isArray(live.spec.actions) ||
      !Array.isArray(live.spec.sections) || !Array.isArray(live.sections) || !Array.isArray(live.bindings) ||
      live.sections.length > 12 || live.spec.sections.length !== live.sections.length ||
      !live.sections.every((section) => typeof section?.sectionId === "string" && record(section.props) && typeof section.definitionRef?.id === "string") ||
      !live.spec.actions.every((action) => typeof action?.actionBindingId === "string") ||
      !live.bindings.every((binding) => typeof binding?.actionBindingId === "string" && typeof binding.bindingDigest === "string")) {
    return undefined;
  }
  // A first read can race the initial lease claim. Another surface already owning it is a stale view.
  if (live.ownerSurface !== null && live.ownerSurface !== "detached") return undefined;
  return live;
}

/** Only an explicit reconciliation updates the binding digests used for subsequent presses. */
export async function readDetachedComposition(open, call, isCurrent) {
  const fresh = await currentComposition(open, call, isCurrent);
  if (!fresh || !isCurrent()) return invalid();
  const live = detachedComposition(fresh);
  open.bootstrap = { ...open.bootstrap, live };
  return { ok: true, live };
}

function holdsPicture(section, ref) {
  const id = section?.definitionRef?.id;
  if (section?.slot === "image" && id === "canvas.image@1") return section.props?.imageRef === ref;
  return section?.slot === "pictures" && (id === "canvas.gallery@1" || id === "canvas.carousel@1") &&
    Array.isArray(section.props?.imageRefs) && section.props.imageRefs.includes(ref) &&
    // Saved specs and older nodes omit rows. When present, they narrow the layout to the imports still held.
    (section.rows === undefined || (Array.isArray(section.rows) && section.rows.some((row) => row?.imageId === ref)));
}

/** A picture named by a row of the surface's own tables, which the parts show as thumbnails. Only picture columns count. */
function rowHoldsPicture(live, ref) {
  const tables = Array.isArray(live.spec.data?.tables) ? live.spec.data.tables : [];
  const rows = live.data?.document?.tables;
  if (!record(rows)) return false;
  return tables.some((table) => Array.isArray(table?.columns) && Array.isArray(rows[table.key]) &&
    table.columns.some((column) => column?.type === "picture" && rows[table.key].some((row) => row?.cells?.[column.key] === ref)));
}

function hasPicture(live, ref) {
  return rowHoldsPicture(live, ref) || live.sections.some((section) =>
    live.availability[section.sectionId] === "live" && holdsPicture(section, ref) &&
    live.spec.sections.some((leaf) => leaf?.sectionId === section.sectionId &&
      leaf.definitionRef?.id === section.definitionRef.id && holdsPicture(leaf, ref)));
}

/** Match the runtime's raster signatures. Never pass through an HTML, SVG or error document with an image label. */
function matchesType(bytes, mimeType) {
  switch (mimeType) {
    case "image/png": return bytes.length >= 24 && bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
    case "image/jpeg": return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/gif": return bytes.length >= 10 && bytes.toString("latin1", 0, 3) === "GIF";
    case "image/webp": return bytes.length >= 16 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP";
    default: return false;
  }
}

export async function readDetachedImage(open, call, isCurrent, imageRef) {
  if (typeof imageRef !== "string" || !/^img_[A-Za-z0-9_-]{1,120}$/.test(imageRef)) return missing();
  // Never authorize an image from the shell's bootstrap. A missing import can still be listed in a saved layout.
  const before = open.bootstrap.live;
  const live = await currentComposition(open, call, isCurrent);
  if (!live || !isCurrent() || !hasPicture(live, imageRef)) return missing();
  const result = await call(`/images/${imageRef}`, { method: "GET", binary: true, maxResponseBytes: MAX_IMAGE_BYTES });
  if (!isCurrent() || !result.ok || !matchesType(result.bytes, result.contentType)) return missing();
  // A reconciliation during the transfer can withdraw the reference while bytes are still arriving.
  const after = open.bootstrap.live;
  if (before !== after && (after.kind !== "composition" || !hasPicture(after, imageRef))) return missing();
  // Copy just the image. A small Node Buffer can share a larger backing allocation with unrelated data.
  return { ok: true, bytes: Uint8Array.from(result.bytes), mimeType: result.contentType };
}
