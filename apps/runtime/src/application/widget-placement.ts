import { createHash } from "node:crypto";

import { messageBlockSchema, nowInstant, type MessageBlock, type WidgetDefinition } from "@clarkcant/contracts";
import { activeGenerations, packageProvidedCapabilities } from "@clarkcant/core";
import { getConversation, messageById, type Database } from "@clarkcant/storage";

import { ownerLocale } from "../host-text.ts";
import { appendHostReply, locateIsolatedFrame } from "../routes/conversations.ts";
import type { NodeServices } from "../services.ts";
import { placeWidget } from "../widget-perform-tool.ts";

/**
 * Placing an installed package's widget from the library, by the person's own press.
 *
 * It goes through the same placement the model uses, so the package gets nothing it would not get from Clark: the frame
 * loads the running generation's code, the offered actions are bound for Clark, and the execution policy still decides
 * each one. No button is bound here, because nothing declares which capability fills which prop; a widget that needs one
 * is left to Clark.
 */

/** How a widget can be put into a conversation from the library. */
export type PlacementMode = "direct" | "ask-clark";

interface PropShape {
  type?: unknown;
  default?: unknown;
  maxLength?: unknown;
  enum?: unknown;
}

/**
 * The props a widget starts with when nobody has said any: its title is its package's name, a required value takes its
 * declared default, the interface language or the first choice. `missing` names what has no such answer.
 */
export function startingProps(
  definition: Pick<WidgetDefinition, "propsSchema">,
  context: { name: string; locale: string },
): { props: Record<string, unknown>; missing: string[] } {
  const schema = definition.propsSchema as { properties?: Record<string, PropShape>; required?: unknown };
  const properties = schema.properties ?? {};
  const props: Record<string, unknown> = {};
  const title = properties.title;
  if (title?.type === "string") {
    props.title = typeof title.maxLength === "number" ? context.name.slice(0, title.maxLength) : context.name;
  }
  const missing: string[] = [];
  for (const key of Array.isArray(schema.required) ? schema.required.map(String) : []) {
    if (Object.hasOwn(props, key)) continue;
    const property = properties[key] ?? {};
    const choices = Array.isArray(property.enum) ? property.enum : undefined;
    if (property.default !== undefined) props[key] = property.default;
    else if (key === "locale" && property.type === "string" && (choices === undefined || choices.includes(context.locale))) {
      props[key] = context.locale;
    } else if (choices !== undefined && choices.length > 0) props[key] = choices[0];
    else missing.push(key);
  }
  return { props, missing };
}

/** Whether a widget has a button that only its package's service can answer. */
function wantsServiceButton(definition: Pick<WidgetDefinition, "propsSchema">): boolean {
  const properties = (definition.propsSchema as { properties?: Record<string, PropShape> }).properties ?? {};
  return Object.entries(properties).some(([key, property]) => key.endsWith("Binding") && property.type === "string");
}

/**
 * For each widget of one installed package that can be put into a conversation now, how: absent for a widget that is
 * not a frame widget, or whose code this node is not running from this package.
 */
export function widgetPlacements(
  services: { runtime: { db: Database; identity: { nodeId: string; ownerPrincipalId: string }; dataDir: string } },
  input: { packageId: string; name: string; definitions: readonly WidgetDefinition[] },
): ReadonlyMap<string, PlacementMode> {
  const modes = new Map<string, PlacementMode>();
  const framed = input.definitions.filter((definition) => definition.renderer === "isolated-app");
  if (framed.length === 0) return modes;
  const node = { db: services.runtime.db, nodeId: services.runtime.identity.nodeId };
  const generation = activeGenerations(node).find((candidate) => candidate.packageId === input.packageId);
  if (generation === undefined) return modes;
  const hasService = packageProvidedCapabilities(node).some((entry) => entry.generation === generation.generationId);
  const locale = ownerLocale(services.runtime);
  for (const definition of framed) {
    const found = locateIsolatedFrame(services.runtime, definition.id);
    // Another package may declare the same id; only the one whose definition is actually served can be placed.
    if (!found.ok || !found.active || found.generationId !== generation.generationId) continue;
    if (found.definition.renderer !== "isolated-app") continue;
    const needsClark =
      (hasService && wantsServiceButton(found.definition)) ||
      startingProps(found.definition, { name: input.name, locale }).missing.length > 0;
    modes.set(definition.id, needsClark ? "ask-clark" : "direct");
  }
  return modes;
}

export type PlacementOutcome =
  | { ok: true; created: boolean; messageId: string; instanceId: string }
  | { ok: false; status: number; code: string; message: string };

/**
 * Put one widget into a conversation as a message of the node's own.
 *
 * The message is named by the request, so a press repeated after a lost answer finds what it already placed instead of
 * placing a second widget.
 */
export function placeInstalledWidget(
  services: Pick<NodeServices, "runtime" | "conductor" | "serviceHost" | "search">,
  input: { conversationId: string; widgetId: string; packageId: string; requestId: string; name: string },
): PlacementOutcome {
  const { db, identity } = services.runtime;
  if (getConversation(db, input.conversationId) === undefined) {
    return { ok: false, status: 404, code: "CONVERSATION_NOT_FOUND", message: "there is no such conversation to place the widget in" };
  }
  const messageId = `msg_place${createHash("sha256")
    .update(JSON.stringify([identity.ownerPrincipalId, input.conversationId, input.widgetId, input.requestId]))
    .digest("hex")
    .slice(0, 32)}`;
  const earlier = messageById(db, input.conversationId, messageId);
  if (earlier !== undefined) {
    const block = earlier.blocks.find((candidate) => candidate.type === "surface");
    return { ok: true, created: false, messageId, instanceId: (block?.type === "surface" && block.snapshot.instanceId) || "" };
  }

  const node = { db, nodeId: identity.nodeId };
  const generation = activeGenerations(node).find((candidate) => candidate.packageId === input.packageId);
  const found = generation === undefined ? undefined : locateIsolatedFrame(services.runtime, input.widgetId);
  if (found === undefined || !found.ok || !found.active || found.generationId !== generation?.generationId) {
    return {
      ok: false,
      status: 409,
      code: "WIDGET_CHANGED",
      message: `${input.widgetId} is not running from ${input.packageId} on this node now`,
    };
  }
  const start = startingProps(found.definition, { name: input.name, locale: ownerLocale(services.runtime) });
  if (start.missing.length > 0) {
    return {
      ok: false,
      status: 409,
      code: "WIDGET_NEEDS_INPUT",
      message: `${input.widgetId} needs ${start.missing.join(", ")} before it can be placed`,
    };
  }

  const placed = placeWidget(services, { messageId: () => messageId }, { widgetId: input.widgetId, props: start.props });
  const blocks: MessageBlock[] = [];
  for (const block of placed.hostBlocks ?? []) {
    const parsed = messageBlockSchema.safeParse(block);
    if (parsed.success) blocks.push(parsed.data);
  }
  if (placed.instanceId === undefined || blocks.length === 0) {
    return { ok: false, status: 409, code: "WIDGET_NOT_PLACED", message: placed.text };
  }
  appendHostReply(services, { conversationId: input.conversationId, blocks, at: nowInstant(), messageId });
  return { ok: true, created: true, messageId, instanceId: placed.instanceId };
}
