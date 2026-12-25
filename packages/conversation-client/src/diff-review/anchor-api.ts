/** Telling the node which change is open and which of its lines is pointed at (`/conversations/:id/diff-anchor`). */
import {
  diffAnchorRequestSchema, diffAnchorResponseSchema, diffAnchorStateSchema,
  type DiffAnchorRequest, type DiffAnchorResponse, type DiffAnchorState,
} from "@clarkcant/contracts";

export type DiffAnchorCall = (method: string, path: string, body?: unknown) => Promise<unknown>;

export interface DiffAnchorApi {
  /** Without `lineId`, the change is open and no line is pointed at. */
  point: (conversationId: string, request: DiffAnchorRequest) => Promise<DiffAnchorResponse>;
  state: (conversationId: string) => Promise<DiffAnchorState>;
  clear: (conversationId: string) => Promise<void>;
}

export function createDiffAnchorApi(call: DiffAnchorCall): DiffAnchorApi {
  const at = (conversationId: string): string => `/conversations/${encodeURIComponent(conversationId)}/diff-anchor`;
  return {
    point: async (conversationId, request) =>
      diffAnchorResponseSchema.parse(await call("POST", at(conversationId), diffAnchorRequestSchema.parse(request))),
    state: async (conversationId) => diffAnchorStateSchema.parse(await call("GET", at(conversationId))),
    clear: async (conversationId) => {
      await call("DELETE", at(conversationId));
    },
  };
}
