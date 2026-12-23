import {
  learnedNameSchema, memoryFileSchema, memoryImportResultSchema, memoryLearningViewSchema, memoryRecordSchema, memoryRevisionSchema, readNodeView, readNodeViewList,
  type LearnedName, type MemoryFile, type MemoryImportResult, type MemoryKind, type MemoryLearningView, type MemoryRecord, type MemoryRevision, type MemoryScope,
} from "@clarkcant/contracts";

/**
 * What the owner does with what Clark remembers, beyond reading the notes.
 *
 * Answers are read tolerantly, so a newer node's extra field does not hide the screen that takes a note away. Everything
 * sent is checked by the node, which decides; nothing here is a rule.
 */
export interface MemoryApi {
  learning(): Promise<MemoryLearningView>;
  /** Ask for a check now. What came of asking is in the view's `now`. */
  check(): Promise<MemoryLearningView>;
  stop(): Promise<void>;
  restore(version: number): Promise<void>;
  writeNote(note: { kind: MemoryKind; scope: MemoryScope; text: string; conversationId?: string; projectId?: string }): Promise<MemoryRecord>;
  editNote(memoryId: string, change: { text?: string; scope?: MemoryScope }): Promise<MemoryRecord>;
  removeNote(memoryId: string): Promise<void>;
  /** How one note has read, newest first. */
  noteRevisions(memoryId: string): Promise<MemoryRevision[]>;
  restoreNote(memoryId: string, revision: number): Promise<void>;
  names(): Promise<LearnedName[]>;
  writeName(name: { heard: string; projectId: string; scope: MemoryScope; conversationId?: string }): Promise<void>;
  editName(nameId: string, change: { heard?: string; scope?: MemoryScope }): Promise<void>;
  forgetName(nameId: string): Promise<void>;
  nameRevisions(nameId: string): Promise<MemoryRevision[]>;
  restoreName(nameId: string, revision: number): Promise<void>;
  exportAll(): Promise<MemoryFile>;
  importAll(file: MemoryFile): Promise<MemoryImportResult>;
  forgetProject(projectId: string): Promise<void>;
}

export type MemoryRequest = (method: string, path: string, body?: unknown) => Promise<unknown>;

const field = (answer: unknown, name: string): unknown =>
  typeof answer === "object" && answer !== null ? (answer as Record<string, unknown>)[name] : undefined;

function read<T>(result: { success: true; data: T } | { success: false; error: Error }): T {
  if (result.success) return result.data;
  throw result.error;
}

const notePath = (memoryId: string): string => `/memory/${encodeURIComponent(memoryId)}`;
const namePath = (nameId: string): string => `/memory/names/${encodeURIComponent(nameId)}`;

export function createMemoryApi(request: MemoryRequest): MemoryApi {
  const revisions = async (path: string): Promise<MemoryRevision[]> =>
    read(readNodeViewList(memoryRevisionSchema, field(await request("GET", `${path}/revisions`), "revisions")));
  const restore = async (path: string, revision: number): Promise<void> => {
    await request("POST", `${path}/revisions/${String(revision)}/restore`);
  };
  return {
    async learning() {
      return read(readNodeView(memoryLearningViewSchema, await request("GET", "/memory/learning")));
    },
    async check() {
      return read(readNodeView(memoryLearningViewSchema, field(await request("POST", "/memory/learning/check"), "view")));
    },
    async stop() {
      await request("POST", "/memory/learning/stop");
    },
    async restore(version) {
      await request("POST", `/memory/versions/${String(version)}/restore`);
    },
    async writeNote(note) {
      return read(readNodeView(memoryRecordSchema, field(await request("POST", "/memory/notes", note), "note")));
    },
    async editNote(memoryId, { text, scope }) {
      const change = { ...(text === undefined ? {} : { text }), ...(scope === undefined ? {} : { scope }) };
      return read(readNodeView(memoryRecordSchema, field(await request("PUT", notePath(memoryId), change), "note")));
    },
    async removeNote(memoryId) {
      await request("DELETE", notePath(memoryId));
    },
    noteRevisions: (memoryId) => revisions(`/memory/notes/${encodeURIComponent(memoryId)}`),
    restoreNote: (memoryId, revision) => restore(`/memory/notes/${encodeURIComponent(memoryId)}`, revision),
    nameRevisions: (nameId) => revisions(namePath(nameId)),
    restoreName: (nameId, revision) => restore(namePath(nameId), revision),
    async names() {
      return read(readNodeViewList(learnedNameSchema, field(await request("GET", "/memory/names"), "names")));
    },
    async writeName(name) {
      await request("POST", "/memory/names", name);
    },
    async editName(nameId, change) {
      await request("PUT", namePath(nameId), change);
    },
    async forgetName(nameId) {
      await request("DELETE", namePath(nameId));
    },
    async exportAll() {
      return memoryFileSchema.parse(await request("GET", "/memory/export"));
    },
    async importAll(file) {
      return read(readNodeView(memoryImportResultSchema, await request("POST", "/memory/import", file)));
    },
    async forgetProject(projectId) {
      await request("POST", "/memory/forget-project", { projectId });
    },
  };
}
