import {
  RESOURCE_REFERENCE_LIMITS,
  dataClassOfText,
  maxDataClass,
  resourceLabelSchema,
  type DataClass,
  type Instant,
  type ResourceOperation,
  type SceneTarget,
  type SceneTargetRefusal,
} from "@clarkcant/contracts";
import {
  getArtifact,
  getAttachment,
  getBrokerArtifact,
  getConversation,
  getPeer,
  getTask,
  getWidgetInstance,
  getWorkRun,
  instanceIsInConversation,
  type Database,
} from "@clarkcant/storage";

/**
 * What this node holds, one kind of resource at a time.
 *
 * A reader answers from the node's own records at the moment it is asked, for one principal. It is what a reference is
 * checked against each time it is used, and what decides whether a scene may show something. Reading is all it does.
 */
export interface ResourceNow {
  label: string;
  /** Changes when the resource does, in a way that makes something pointed at earlier no longer the same thing. */
  revision: string;
  sensitivity: DataClass;
  /** What this principal may do with it now. Empty when it is somebody else's. */
  operations: readonly ResourceOperation[];
  /** The conversation it belongs to, which takes a kept reference along when it is deleted. */
  conversationId?: string;
  /** What it says, as a file of its own, for a kind this node keeps nowhere but where it was found. */
  copy?: { name: string; text: string };
}

/** `undefined`: this node holds nothing by that id. */
export type ResourceReader = (input: { db: Database; resourceId: string; principalId: string; at: Instant }) => ResourceNow | undefined;

const SHOWN: readonly ResourceOperation[] = ["view", "read"];
const NOT_THEIRS: readonly ResourceOperation[] = [];

/** A resource's own name as a reference may carry it: one line, bounded, and never a location on this machine. */
export function referenceLabel(name: string | undefined, fallback: string): string {
  const line = (name ?? "").replace(/\s+/g, " ").trim().slice(0, RESOURCE_REFERENCE_LIMITS.labelMaxChars).trim();
  return resourceLabelSchema.safeParse(line).success ? line : fallback;
}

function now(input: Omit<ResourceNow, "sensitivity"> & { atLeast: DataClass }): ResourceNow {
  const { atLeast, ...rest } = input;
  return { ...rest, sensitivity: maxDataClass([atLeast, dataClassOfText(input.label)]) };
}

export const BUILT_IN_RESOURCE_READERS: Readonly<Record<string, ResourceReader>> = {
  /** A conversation goes on under one id. Its next message does not make it a different conversation. */
  conversation({ db, resourceId }) {
    const found = getConversation(db, resourceId);
    if (found === undefined) return undefined;
    const label = referenceLabel(found.title, "conversation");
    return now({ label, revision: found.createdAt, atLeast: "internal", operations: SHOWN, conversationId: resourceId });
  },
  task({ db, resourceId }) {
    const found = getTask(db, resourceId);
    if (found === undefined) return undefined;
    const label = referenceLabel(found.goal, "task");
    return now({ label, revision: String(found.revision), atLeast: "internal", operations: SHOWN, conversationId: found.conversationId });
  },
  "background-work"({ db, resourceId }) {
    const found = getWorkRun(db, resourceId);
    if (found === undefined) return undefined;
    return now({
      label: referenceLabel(found.title, "work"),
      // A run that was asked for again is a new run under its own id, so its state is all that can change here.
      revision: found.state,
      atLeast: "internal",
      operations: SHOWN,
      ...(found.conversationId === undefined ? {} : { conversationId: found.conversationId }),
    });
  },
  "widget-instance"({ db, resourceId, principalId }) {
    const found = getWidgetInstance(db, resourceId);
    if (found === undefined) return undefined;
    return now({
      label: referenceLabel(found.definitionRef.id, "widget"),
      revision: String(found.revision),
      atLeast: "internal",
      operations: found.ownerPrincipalId === principalId ? SHOWN : NOT_THEIRS,
    });
  },
  artifact({ db, resourceId, principalId, at }) {
    const found = getArtifact(db, resourceId);
    if (found === undefined || found.digest === "") return undefined;
    if (found.expiresAt !== undefined && Date.parse(found.expiresAt) <= Date.parse(at)) return undefined;
    // An artifact a widget holds has an owner; one Clark made for the conversation is the node owner's.
    const held = getBrokerArtifact(db, resourceId);
    return now({
      label: referenceLabel(held?.name, "file"),
      revision: found.digest,
      atLeast: "confidential",
      operations: held === undefined || held.ownerPrincipalId === principalId ? SHOWN : NOT_THEIRS,
      ...(held === undefined ? {} : { conversationId: held.conversationId }),
    });
  },
  attachment({ db, resourceId, principalId }) {
    const found = getAttachment(db, resourceId, principalId);
    if (found === undefined) return undefined;
    const label = referenceLabel(found.filename, "file");
    return now({ label, revision: found.sha256, atLeast: "confidential", operations: SHOWN, conversationId: found.conversationId });
  },
};

const UNKNOWN: SceneTargetRefusal = { code: "TARGET_UNKNOWN", message: "this node holds nothing by that id for you to show" };

/**
 * Whether a scene may show something.
 *
 * On this node it has to be there and be the person's. On another it is enough that the node is one they paired and
 * have not revoked: what that node holds is for it to say when the item is opened.
 */
export function checkSceneTarget(
  input: { db: Database; nodeId: string; principalId: string; at: Instant },
  target: SceneTarget,
): SceneTargetRefusal | undefined {
  if (target.kind === "note") return undefined;
  const { db, principalId, at } = input;
  if (target.nodeId !== input.nodeId) {
    const peer = getPeer(db, target.nodeId);
    if (peer !== undefined && peer.trustedAt !== null && peer.revokedAt === null) return undefined;
    return { code: "TARGET_NODE_UNKNOWN", message: "that is on a computer this one is not paired with" };
  }
  const holds = (kind: string, resourceId: string): ResourceNow | undefined => {
    const found = BUILT_IN_RESOURCE_READERS[kind]?.({ db, resourceId, principalId, at });
    return found?.operations.includes("view") === true ? found : undefined;
  };
  switch (target.kind) {
    case "conversation":
      return holds("conversation", target.conversationId) === undefined ? UNKNOWN : undefined;
    case "task":
      return holds("task", target.taskId) === undefined ? UNKNOWN : undefined;
    case "background-work":
      return holds("background-work", target.workId) === undefined ? UNKNOWN : undefined;
    case "widget":
      return holds("widget-instance", target.instanceId) === undefined || !instanceIsInConversation(db, target) ? UNKNOWN : undefined;
    case "artifact":
      return holds("artifact", target.artifactId)?.revision === target.revision ? undefined : UNKNOWN;
  }
}
