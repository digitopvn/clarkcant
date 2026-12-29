import type {
  SavedToolChange,
  SavedToolCreateRequest,
  SavedToolDetail,
  SavedToolDraft,
  SavedToolEditRequest,
  SavedToolFile,
  SavedToolImportAnswer,
  SavedToolOfferRequest,
  SavedToolOffers,
  SavedToolOpened,
  SavedToolOpenRequest,
  SavedToolPreview,
  SavedToolPreviewRequest,
  SavedToolSummary,
  SavedToolVariantRequest,
} from "@clarkcant/contracts";

/**
 * The node's saved-tool routes as typed calls. A refusal is thrown with the node's `code`, which the page turns into its
 * own words (`savedToolRefusal`); nothing the node writes in English is shown to a person.
 */

export type SavedToolCall = <T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown) => Promise<T>;

export interface SavedToolComparison {
  from: number;
  to: number;
  changes: SavedToolChange[];
}

export interface SavedToolsApi {
  list(): Promise<SavedToolSummary[]>;
  detail(toolId: string, version?: number): Promise<SavedToolDetail>;
  draft(instanceId: string): Promise<SavedToolDraft>;
  create(request: SavedToolCreateRequest): Promise<SavedToolSummary>;
  edit(toolId: string, request: SavedToolEditRequest): Promise<SavedToolSummary>;
  compare(toolId: string, from: number, to: number): Promise<SavedToolComparison>;
  restore(toolId: string, version: number, expectedVersion: number): Promise<SavedToolSummary>;
  undo(toolId: string, expectedVersion: number): Promise<SavedToolSummary>;
  clone(toolId: string, name: string): Promise<SavedToolSummary>;
  remove(toolId: string): Promise<void>;
  bringBack(toolId: string): Promise<void>;
  preview(toolId: string, request: SavedToolPreviewRequest): Promise<SavedToolPreview>;
  open(toolId: string, request: SavedToolOpenRequest): Promise<SavedToolOpened>;
  variant(toolId: string, request: SavedToolVariantRequest): Promise<SavedToolSummary>;
  exportFile(toolId: string, options: { version?: number; withoutSample?: boolean }): Promise<{ file: SavedToolFile; filename: string }>;
  checkFile(text: string): Promise<SavedToolImportAnswer>;
  importFile(text: string): Promise<SavedToolSummary>;
  /** The tools installed packages carry that the person has not added. */
  offers(): Promise<SavedToolOffers>;
  addOffer(request: SavedToolOfferRequest): Promise<SavedToolSummary>;
}

export function createSavedToolsApi(call: SavedToolCall): SavedToolsApi {
  const at = (toolId: string, rest = ""): string => `/saved-tools/${encodeURIComponent(toolId)}${rest}`;
  return {
    list: async () => (await call<{ tools: SavedToolSummary[] }>("GET", "/saved-tools")).tools,
    detail: (toolId, version) => call("GET", at(toolId, version === undefined ? "" : `?version=${String(version)}`)),
    draft: (instanceId) => call("POST", "/saved-tools/draft", { instanceId }),
    create: (request) => call("POST", "/saved-tools", request),
    edit: (toolId, request) => call("POST", at(toolId, "/versions"), request),
    compare: (toolId, from, to) => call("GET", at(toolId, `/diff?from=${String(from)}&to=${String(to)}`)),
    restore: (toolId, version, expectedVersion) => call("POST", at(toolId, "/restore"), { version, expectedVersion }),
    undo: (toolId, expectedVersion) => call("POST", at(toolId, "/undo"), { expectedVersion }),
    clone: (toolId, name) => call("POST", at(toolId, "/clone"), { name }),
    remove: async (toolId) => { await call("DELETE", at(toolId)); },
    bringBack: async (toolId) => { await call("POST", at(toolId, "/undelete"), {}); },
    preview: (toolId, request) => call("POST", at(toolId, "/preview"), request),
    open: (toolId, request) => call("POST", at(toolId, "/open"), request),
    variant: (toolId, request) => call("POST", at(toolId, "/variant"), request),
    exportFile: (toolId, { version, withoutSample }) => {
      const query = [...(version === undefined ? [] : [`version=${String(version)}`]), ...(withoutSample === true ? ["withoutSample=1"] : [])];
      return call("GET", at(toolId, `/export${query.length === 0 ? "" : `?${query.join("&")}`}`));
    },
    checkFile: (text) => call("POST", "/saved-tools/import/check", { text }),
    importFile: (text) => call("POST", "/saved-tools/import", { text }),
    offers: () => call("GET", "/saved-tools/offers"),
    addOffer: (request) => call("POST", "/saved-tools/offers", request),
  };
}
