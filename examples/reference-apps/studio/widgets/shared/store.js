/*
 * A studio document kept as JSON files on the node.
 *
 * Every saved version is a file written through `api.artifacts`; widget state only names them, so a document larger than
 * the state bound still persists and a reload reads the same bytes. Each state write names the revision it was made
 * from: two views of one document never overwrite each other silently, and the one that lost re-reads what won.
 */

export const STORE_LIMITS = Object.freeze({
  /** Versions kept for undo, the newest included, and undone versions kept for redo. */
  versions: 8,
  chunk: 262_144,
  bytes: 512 * 1024,
});

const isRef = (ref) =>
  typeof ref === "object" && ref !== null && ref.v === 1 && typeof ref.artifactId === "string" && typeof ref.sizeBytes === "number";

const entriesOf = (value) =>
  (Array.isArray(value) ? value : [])
    .filter((entry) => typeof entry === "object" && entry !== null && Number.isInteger(entry.n) && isRef(entry.ref))
    .slice(-STORE_LIMITS.versions);

export async function readBytes(api, ref, limit = STORE_LIMITS.bytes) {
  const parts = [];
  let offset = 0;
  for (;;) {
    const { bytes, eof } = await api.artifacts.read(ref, { offset, length: STORE_LIMITS.chunk });
    parts.push(bytes);
    offset += bytes.byteLength;
    if (offset > limit) throw new Error("FILE_TOO_LARGE");
    if (eof || bytes.byteLength === 0) break;
  }
  const all = new Uint8Array(offset);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.byteLength;
  }
  return all;
}

export async function writeFile(api, bytes, mimeType, name) {
  let ref = await api.artifacts.create({ mimeType, name });
  for (let offset = 0; offset < bytes.byteLength; offset += STORE_LIMITS.chunk) {
    ref = await api.artifacts.write(ref, bytes.subarray(offset, offset + STORE_LIMITS.chunk));
  }
  return api.artifacts.finalize(ref);
}

/** Hand a copy to the person's Save As, and give the temporary file back whether or not they saved it. */
export async function exportFile(api, bytes, mimeType, name) {
  const copy = await writeFile(api, bytes, mimeType, name);
  try {
    return await api.artifacts.export(copy, { suggestedName: name });
  } finally {
    api.artifacts.discard(copy).catch(() => undefined);
  }
}

export const fileName = (title, extension) => {
  const base = String(title).replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ").trim().slice(0, 80) || "untitled";
  return `${base}.${extension}`;
};

/**
 * `parse` turns a file's text into a document and throws on one it cannot trust; `serialize` writes one.
 * `onElsewhere` is called after another view's version was read, so the screen can be drawn again.
 */
export function createDocumentStore({ api, parse, serialize, nameOf, onElsewhere }) {
  let state = { versions: [], redo: [] };
  let revision = 0;
  let queue = Promise.resolve();
  let doc;
  // Moves on whenever the screen is taken back to what is saved: a change drawn before that was built on what it dropped.
  let epoch = 0;
  let dropped;

  const serial = (task) => {
    const next = queue.then(task, task);
    queue = next.catch(() => undefined);
    return next;
  };

  const readState = () => {
    const value = api.state.get() ?? {};
    state = { versions: entriesOf(value.versions), redo: entriesOf(value.redo) };
    revision = api.state.revision();
  };

  const head = () => state.versions[state.versions.length - 1];

  const readHead = async (entry) =>
    entry === undefined ? undefined : parse(new window.TextDecoder("utf-8", { fatal: true }).decode(await readBytes(api, entry.ref)));

  async function load() {
    readState();
    doc = await readHead(head());
    return doc;
  }

  /** The screen went back to what is saved: changes queued before this were built on what it dropped, and end here. */
  const takenBack = (result) => {
    epoch += 1;
    dropped = result;
    return result;
  };

  const discard = (entries) => {
    for (const entry of entries) api.artifacts.discard(entry.ref).catch(() => undefined);
  };

  /** Write the state made from the screen's revision. False when another view changed it first: that one is read. */
  async function write(next) {
    try {
      await api.state.update(revision, { name: nameOf(), versions: next.versions, redo: next.redo });
      state = next;
      revision = api.state.revision();
      return { ok: true };
    } catch (error) {
      const message = String(error?.message ?? error).slice(0, 300);
      const elsewhere = /STALE|REVISION|cũ/iu.test(message);
      doc = await load();
      onElsewhere?.();
      return takenBack({ ok: false, elsewhere, reason: message });
    }
  }

  return {
    load: () => serial(load),
    document: () => doc,
    version: () => head()?.n ?? 0,
    canUndo: () => state.versions.length > 1,
    canRedo: () => state.redo.length > 0,

    /** Keep `next` as a new version: its file first, then the state that names it. */
    commit: (next, by) => {
      const made = epoch;
      return serial(async () => {
        if (made !== epoch) return dropped;
        let ref;
        try {
          const bytes = new window.TextEncoder().encode(serialize(next));
          if (bytes.byteLength > STORE_LIMITS.bytes) return takenBack({ ok: false, tooLarge: true, reason: "FILE_TOO_LARGE" });
          ref = await writeFile(api, bytes, "application/json", fileName(nameOf(), "json"));
        } catch (error) {
          return takenBack({ ok: false, reason: String(error?.message ?? error).slice(0, 300) });
        }
        const number = Math.max(0, ...state.versions.map((entry) => entry.n), ...state.redo.map((entry) => entry.n)) + 1;
        const all = [...state.versions, { n: number, ref, by, at: new Date().toISOString() }];
        const gone = [...all.slice(0, -STORE_LIMITS.versions), ...state.redo];
        const written = await write({ versions: all.slice(-STORE_LIMITS.versions), redo: [] });
        if (!written.ok) {
          discard([{ ref }]);
          return written;
        }
        discard(gone);
        doc = next;
        return written;
      });
    },

    undo: () =>
      serial(async () => {
        if (state.versions.length < 2) return { ok: false };
        const versions = state.versions.slice(0, -1);
        const before = await readHead(versions[versions.length - 1]);
        const written = await write({ versions, redo: [...state.redo, head()].slice(-STORE_LIMITS.versions) });
        if (written.ok) doc = before;
        return written;
      }),

    redo: () =>
      serial(async () => {
        const entry = state.redo[state.redo.length - 1];
        if (entry === undefined) return { ok: false };
        const after = await readHead(entry);
        const written = await write({ versions: [...state.versions, entry].slice(-STORE_LIMITS.versions), redo: state.redo.slice(0, -1) });
        if (written.ok) doc = after;
        return written;
      }),

    /** Another view's write moves the revision past the one this screen holds; this view's own writes do not. */
    watch: () =>
      api.state.subscribe((_state, next) => {
        void serial(async () => {
          if (next <= revision) return;
          doc = await load();
          takenBack({ ok: false, elsewhere: true, reason: "STALE_REVISION" });
          onElsewhere?.();
        });
      }),
  };
}
