/**
 * The drafts of notes and forms: what the person typed and has not saved or sent, read and written for their own page.
 *
 * Only the built-in widgets that collect words keep one, and only in a conversation that holds the widget. Nothing here
 * touches the widget's state or revision, so a keystroke never supersedes a history entry, and nothing here is read by
 * Clark.
 *
 * A form sent to wait on an approval keeps its draft, marked with that approval, so a "no" loses nothing. Once what was
 * approved has run, the draft is dropped as it is next read, so a reload does not offer the sent values again.
 */

import {
  NOTE_ID,
  type WidgetDraftRead,
  DRAFT_WIDGET_IDS,
  formDraftSchema,
  noteBodySchema,
  parseFields,
  widgetDraftWriteSchema,
} from "@clarkcant/contracts";
import { getInstance, type KeptDraft, readKeptDraft, writeKeptDraft } from "@clarkcant/core";
import { approvalRan, instanceIsInConversation } from "@clarkcant/storage";

import { type GatewayResponse, fail, json } from "../routes/http.ts";
import type { NodeServices } from "../services.ts";

type DraftServices = Pick<NodeServices, "runtime" | "conductor">;

function read(draft: KeptDraft): WidgetDraftRead {
  return {
    version: draft.version,
    ...(draft.body === undefined ? {} : { draft: draft.body }),
    ...(draft.baseRevision === undefined ? {} : { baseRevision: draft.baseRevision }),
    ...(draft.savedAt === undefined ? {} : { savedAt: draft.savedAt }),
  };
}

type Target = { ok: true; definitionId: string; props: Record<string, unknown> } | { ok: false; response: GatewayResponse };

function draftTarget(services: DraftServices, conversationId: string, instanceId: string): Target {
  const instance = getInstance(services.conductor, instanceId);
  if (
    instance === undefined ||
    instance.ownerPrincipalId !== services.runtime.identity.ownerPrincipalId ||
    !instanceIsInConversation(services.runtime.db, { conversationId, instanceId })
  ) {
    return { ok: false, response: fail(404, "RESOURCE_NOT_FOUND", "that widget is not in this conversation") };
  }
  const definitionId = instance.definitionRef.id;
  if (!DRAFT_WIDGET_IDS.includes(definitionId)) {
    return { ok: false, response: fail(400, "DRAFT_UNSUPPORTED", "this widget keeps no draft") };
  }
  return { ok: true, definitionId, props: instance.props };
}

/** The draft in the shape its widget holds, or the reason it does not fit. */
function draftProblem(definitionId: string, props: Record<string, unknown>, draft: Record<string, unknown>): string | undefined {
  if (definitionId === NOTE_ID) return noteBodySchema.safeParse(draft).success ? undefined : "a note's draft is its body";
  const parsed = formDraftSchema.safeParse(draft);
  if (!parsed.success) return "a form's draft is the values of its fields";
  const names = new Set((parseFields(props.fields) ?? []).map((field) => field.name));
  const unknown = Object.keys(parsed.data.values).filter((name) => !names.has(name));
  return unknown.length === 0 ? undefined : `this form has no field named ${unknown.join(", ")}`;
}

export function readWidgetDraft(services: DraftServices, conversationId: string, instanceId: string): GatewayResponse {
  const target = draftTarget(services, conversationId, instanceId);
  if (!target.ok) return target.response;
  const kept = readKeptDraft(services.conductor, instanceId);
  const approvalId = kept.body?.awaitingApproval;
  if (typeof approvalId === "string" && approvalRan(services.runtime.db, services.runtime.identity.ownerPrincipalId, approvalId)) {
    writeKeptDraft(services.conductor, { instanceId, expectedVersion: kept.version, body: undefined });
    return json(200, read(readKeptDraft(services.conductor, instanceId)));
  }
  return json(200, read(kept));
}

export function writeWidgetDraft(services: DraftServices, conversationId: string, instanceId: string, body: unknown): GatewayResponse {
  const target = draftTarget(services, conversationId, instanceId);
  if (!target.ok) return target.response;
  const request = widgetDraftWriteSchema.safeParse(body);
  if (!request.success) return fail(400, "INVALID_SCHEMA", "a draft write names the version it saw and the draft, or null");
  const { draft, expectedVersion, baseRevision } = request.data;
  const problem = draft === null ? undefined : draftProblem(target.definitionId, target.props, draft);
  if (problem !== undefined) return fail(400, "INVALID_DRAFT", problem);
  const written = writeKeptDraft(services.conductor, {
    instanceId,
    expectedVersion,
    body: draft ?? undefined,
    ...(baseRevision === undefined ? {} : { baseRevision }),
  });
  if (!written.ok) {
    return json(409, {
      code: written.code,
      message: "this draft was changed somewhere else; what was typed here was not written over it",
      ...read(written.draft),
    });
  }
  return json(200, { version: written.version });
}
