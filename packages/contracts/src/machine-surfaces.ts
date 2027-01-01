import { isPersonOnlyPreference } from "./person-only-preferences.ts";
import { COMPOSER_SURFACE_HEADER } from "./surfaces.ts";

/**
 * Routes a machine surface must not relay.
 *
 * Approving a guarded action, deciding a package capability, confirming an app intent, trusting a paired peer and
 * issuing a grant are each the person's decision. MCP has no tool for any of them, and the generic relays - the
 * WebSocket `request` frame and `clarkcant api` - would otherwise reach the same decision by path. They refuse these
 * routes instead, so an AI client handed one of those surfaces cannot approve its own action or widen its own trust.
 * Exporting a table to a CSV file is the person's too: it hands a whole dataset over as a download. The person's own
 * surfaces call the routes over HTTP as before. Stop, answering a question and reading stay reachable everywhere.
 * Saying whether an effect whose outcome was unknown took effect is the person's for the same reason as an approval: it
 * decides what a task may report about itself. Installing the update a notice announces is the person's too: it puts new
 * code on the machine and grants that code the capabilities its manifest asks for, which is exactly the trust an AI
 * client must not be able to widen for itself. Installing a package at all is the person's for the same reason, and so
 * is deciding an install their execution policy asked about: that decision runs the install.
 * Saving a widget's artifact to a file (Save As) and handing a widget a file the person picked are the person's too:
 * one writes onto their machine, the other grants a widget bytes it could not otherwise reach. A widget's browser token
 * is asked for only by the host chrome showing that widget: through a machine surface it would be a provider credential
 * handed to whoever relayed the request. Connecting a package's service to an account is the person's for the same
 * reason: it is the consent that lets the package act on that account. Writing the node's map tile policy directly, or
 * undoing a write, is the person's too: a machine surface that wants it changed asks Clark, whose `set_map_tiles` is
 * decided by the execution policy like any other effect. Entering or removing the map tile key is the person's alone:
 * it binds the key to the one origin the node will send it to, and nothing else can move it to another. Writing which
 * projects a package's instructions apply in, or undoing a write, is the person's too: a machine surface that wants one
 * enabled asks Clark, whose `manage_package` is decided by the execution policy. That policy, how much a coding agent
 * may touch and every other setting that widens what Clark may do (`isPersonOnlyPreference`), and undoing one, are the
 * person's alone: nothing asks Clark for them on another's behalf. So is removing a copy an agent worked in, which can
 * hold the only version of its work.
 * Settling an edit that met another on a workspace scene is the person's too: it lets go of words somebody wrote, and
 * nothing else may decide whose. A machine surface can make edits there and read which of them are waiting; the commands
 * route refuses it any edit that would let one go.
 * Pointing at code from an editor (a `code-symbol` on `POST /workspace/references`) is the person's too, because the next
 * "fix this function" acts on it. The references route refuses that itself: the path is the same for every kind of thing.
 * Letting a browser into the node or shutting one out is the person's: a machine surface that could ask for a sign-in
 * code could hand the node to anyone. Inviting another machine to pair, using its code and writing it down are the
 * person's like confirming it is, and so is starting a task that may run on another of their machines and take files
 * with it: a machine surface that wants work done there asks Clark. So is the other direction, letting a paired machine run
 * work here or taking that back. Seeing where a task runs, and what another machine may do here, stays reachable.
 *
 * Segments are split the way the gateway splits them (on `/`, empty segments dropped, no decoding), so a path this
 * lets through cannot reach one of these routes under another spelling. A route guarded here must not decode the
 * segment it is matched on either — the notice-action route takes its action name raw and refuses anything that is not
 * a plain action id, so `/actions/%75pdate` is refused rather than read as `update`.
 */
export function isPersonOnlyRoute(method: string, path: string): boolean {
  const verb = method.toUpperCase();
  const segments = (path.split("?")[0] ?? "").split("/").filter((segment) => segment !== "");
  const [first, second, third, fourth, fifth, sixth] = segments;
  // POST /stop/resume: letting work start again after an emergency stop. A program may stop everything, never undo it.
  if (verb === "POST" && first === "stop" && second === "resume") return true;
  // POST /automations/:id/state: the person's own buttons. An agent changes an automation through its tool, which the
  // execution policy and audit see.
  if (verb === "POST" && first === "automations") return true;
  // Private comparisons and draft previews belong to the person.
  if (verb === "POST" && first === "tasks" && (third === "diff-status" || third === "selected-patch" || third === "review-selected-patch" || third === "readme-review" || third === "readme-preview" || third === "readme-undo") && segments.length === 3) return true;
  // The line of a diff a person points at, and what they then said about it: "this line" acts on what only they may set.
  if (first === "conversations" && third === "diff-anchor" && segments.length === 3) return true;
  // POST /tasks/:id/changes, /changes/bring and /changes/take-out: what of an agent's work goes into the person's own
  // folder. An agent reaching this node through a relay could otherwise accept its own work.
  if (first === "tasks" && third === "changes") return true;
  // PUT /preferences/<key> and POST /preferences/<key>/undo, for each setting that widens what Clark may do. An AI
  // client that could write the execution policy could answer, once and for all, every question it would be asked.
  if (first === "preferences" && isPersonOnlyPreference(second ?? "")) {
    return (verb === "PUT" && segments.length === 2) || (verb === "POST" && segments.length === 3 && third === "undo");
  }
  // POST and DELETE under /web-sessions: a sign-in code lets a new browser in, and revoking one shuts a browser out.
  // Listing them stays reachable. The browser's own exchange is refused too: it is a page's request, never a relay's.
  if (first === "web-sessions") return verb !== "GET";
  if (first === "web-session") return true;
  // PUT and DELETE /map-tiles/key: the tile provider's key, and the origin it is bound to. Reading whether one is saved,
  // and for which origin, stays reachable.
  if (first === "map-tiles" && second === "key" && segments.length === 2) return verb !== "GET";
  // POST /image-edits and every write under it: sending a photo to an image service, repeating a request that may charge
  // twice, deciding what becomes of the result, and the service's key. Reading what became of an edit stays reachable.
  if (first === "image-edits") return verb !== "GET";
  // Every write under /memory but removing one note, GET /memory/export and the earlier versions of a note or a name:
  // what Clark takes as the person's own words in every later conversation. An AI client that could write, restore or
  // import a note would be speaking for them, a whole file of what they said is theirs to take away, and what they
  // corrected is no longer what they say. Reading the notes and removing one stay reachable.
  if (first === "memory") {
    if (verb === "GET") return second === "export" || segments.length > 2;
    return !(verb === "DELETE" && segments.length === 2);
  }
  // PUT /decision-provider and PUT or DELETE /decision-provider/credential[/:provider]: choosing the decision provider and
  // entering or removing its key. Reading the effective provider, its model and where its key comes from stays reachable.
  if (first === "decision-provider") return verb !== "GET";
  // POST /credentials and DELETE /credentials/:name: storing or removing any key in the node's vault. A key decides whose
  // account the node acts on (the TypeSafe key sends decisions to that account), so an AI client must not plant its own
  // or take the person's away. Whether a key is set stays readable through `GET /readiness`.
  if (first === "credentials") return verb !== "GET";
  // POST /coding-agents/copies/:id/remove and /open: a copy can hold the only version of what an agent wrote, and throwing
  // that away is the person's choice. Which copies there are, and what is only in them, stays readable.
  if (first === "coding-agents") return verb !== "GET";
  // Every write under /skill-revisions: which words a skill gives a model, how it was evaluated and whether it is
  // trusted. A program that could write it could rewrite its own instructions. Reading stays reachable.
  if (first === "skill-revisions") return verb !== "GET";
  // Every write under /saved-tools, and the file one is exported to: what a tool keeps of the data it was made with, which
  // new data goes into it and what of this node it may read are the person's to decide, one opening at a time. A machine
  // surface can list the tools and read one; Clark opens the panel through an app intent and the person does the rest.
  if (first === "saved-tools") return verb !== "GET" || third === "export";
  // Everything under /workspace/screens: which of the person's screens are open, and which one has the microphone. A
  // program is not a screen, and one that could say the person went on somewhere else could cut them off mid-sentence.
  if (first === "workspace" && second === "screens") return true;
  // Signing in to and out of AI providers, and following a sign-in: whose account the node's models run on is the
  // person's to decide, and a sign-in's page and codes are theirs to see. Listing which providers are signed in stays
  // reachable, as the model picker's own catalogue is.
  if (first === "providers") return !(verb === "GET" && second === "auth" && segments.length === 2);
  // PUT and DELETE /peers/:id/allowance: what another machine may do on this one. An AI client that could write it could
  // let a machine in, or shut out one the person counts on. Reading it stays reachable.
  if (first === "peers" && third === "allowance") return verb !== "GET";
  // GET and PUT /conversations/:id/widgets/:instanceId/draft: words the person typed into a note or a form and has not
  // saved or sent. An AI client reads what they saved, never what they are still writing, and writes no words for them.
  if (first === "conversations" && third === "widgets" && fifth === "draft" && segments.length === 5) return true;
  // PUT /conversations/:id/pins/:pinId/refresh-policy and POST .../refresh: keeping a pinned view up to date is a
  // standing grant only the person gives, and each allowed read spends that grant's budget. Pinning itself stays open.
  if (first === "conversations" && third === "pins" && (fifth === "refresh-policy" || fifth === "refresh")) return true;
  if (verb !== "POST") return false;
  switch (segments.length) {
    case 1:
      // POST /grants, and POST /autonomy: the same execution policy in the shape older clients write.
      return first === "grants" || first === "autonomy";
    case 2:
      // POST /app-intents/confirm, and POST /packages/install: putting a package's code on the machine. Only the app's
      // own install button calls it; the agents list, uninstall and roll back packages but never install one.
      // POST /widget-dev/sessions installs a folder's package the same way, so it is the person's too; a machine surface
      // that wants one asks Clark, whose `develop_widget` is decided by the execution policy like any install.
      return (
        (first === "app-intents" && second === "confirm") ||
        (first === "packages" && second === "install") ||
        (first === "widget-dev" && second === "sessions") ||
        // POST /peers/invites, /peers/join and /peers/record: who this machine may be paired with.
        (first === "peers" && (second === "invites" || second === "join" || second === "record")) ||
        // POST /mesh/tasks: work, and the files named with it, on another of the person's machines.
        (first === "mesh" && second === "tasks")
      );
    case 3:
      // POST /tasks/:id/desktop-shot: a picture of the person's own screen, which only they may say belongs to a shot.
      if (first === "tasks" && (third === "website-preview" || third === "desktop-shot")) return true;
      // POST /peers/:id/confirm, and POST /app-intents/host-control/:controlId: the screen's own report of
      // what it did with an agent's app-control action, which a machine surface must not be able to forge.
      // POST /effects/:effectId/reconcile: what the person saw of an effect whose outcome nobody observed. An AI client
      // that could say "that push landed" could clear its own task's uncertainty and then report its own success.
      return (
        (first === "conversations" && third === "delete") ||
        (first === "peers" && third === "confirm") ||
        (first === "app-intents" && second === "host-control") ||
        // POST /app-intents/widget-perform/:performId: the screen's report of what a widget's frame did with an action
        // Clark asked it to perform. Forged, it would tell Clark a widget changed what it never changed.
        (first === "app-intents" && second === "widget-perform") ||
        (first === "effects" && third === "reconcile") ||
        // POST /artifacts/:id/export: Save As, the bytes of an artifact written to a file on the person's machine.
        (first === "artifacts" && third === "export") ||
        // POST /widget-dev/chosen-folders/forget: taking back which folders Clark may develop in is the person's, as
        // choosing them is.
        (first === "widget-dev" && second === "chosen-folders" && third === "forget") ||
        // POST /packages/:id/connection: connecting a package's service to the person's account. Consent is the host's
        // and the person's; an AI client that could start it could grant a package an account nobody chose to give it.
        (first === "packages" && third === "connection") ||
        // POST /packages/instructions/turn-off: the person's Turn off in Settings, one pair at a time. A machine surface
        // that wants a package's instructions off asks Clark, whose `manage_package` the execution policy decides.
        (first === "packages" && second === "instructions" && third === "turn-off") ||
        // POST /packages/widgets/place: the person's Add to conversation in the widget library. A machine surface that
        // wants a widget placed asks Clark, whose `place_widget` puts it in Clark's own reply.
        (first === "packages" && second === "widgets" && third === "place")
      );
    case 4:
      // POST /feedback/reports/:id/publish: filing a report on GitHub with the person's token, only on the person's own
      // Create issue press. Nothing else files one: a machine surface, or Clark through `report_feedback`, can only
      // prepare a report and show it to the person.
      if (first === "feedback" && second === "reports" && fourth === "publish") return true;
      // POST /widget-dev/sessions/:id/rebuild and /place: installing the folder's newest build, and placing it. Stopping
      // a session (DELETE) and reading one stay reachable everywhere.
      if (first === "widget-dev" && second === "sessions") return fourth === "rebuild" || fourth === "place";
      // POST /packages/approvals/:id/decision: a capability for an installed generation, or an install the policy asked about
      return first === "packages" && second === "approvals" && fourth === "decision";
    case 5:
      // POST /conversations/:id/approvals/:approvalId/decide (a card) and
      // POST /tasks/:id/approvals/:approvalId/decide (an approval a running task raised, which has no card)
      if ((first === "conversations" || first === "tasks") && third === "approvals" && fifth === "decide") return true;
      // POST /conversations/:id/messages/:messageId/retry-with-model: the recovery button on a refused message. It sends
      // the person's own words again, to a model they pick by pressing it.
      if (first === "conversations" && third === "messages" && fifth === "retry-with-model") return true;
      // POST /conversations/:id/widgets/:instanceId/export: a table's rows written to a file for the person to
      // download. A machine surface reads the conversation instead; a whole dataset handed over as a file is not a read
      // an AI client should be able to make on the person's behalf.
      if (first === "conversations" && third === "widgets" && fifth === "export") return true;
      // POST /conversations/:id/widgets/:instanceId/browser-tokens: a provider token handed to the frame the person is
      // looking at. Only the host chrome that mounted the frame asks for one; a machine surface would be asking for a
      // credential to keep.
      if (first === "conversations" && third === "widgets" && fifth === "browser-tokens") return true;
      // POST /inbox/notices/:id/actions/update or turn-on-parts: installing the version an update notice names, or
      // turning on the parts an install left out.
      return first === "inbox" && second === "notices" && fourth === "actions" && (fifth === "update" || fifth === "turn-on-parts");
    case 6:
      // POST /workspace/scenes/:sceneId/conflicts/:conflictId/resolve: which of two people's words stay on the scene.
      if (first === "workspace" && second === "scenes" && fourth === "conflicts" && sixth === "resolve") return true;
      // POST /conversations/:id/widgets/:instanceId/artifacts/pick: a file the person chose in host chrome, granted to
      // a widget. The grant is the person's choice; a machine surface cannot make it for them.
      return first === "conversations" && third === "widgets" && fifth === "artifacts" && sixth === "pick";
    default:
      return false;
  }
}

/** The refusal a machine surface gives for a person-only route, in the shape every surface uses. */
export const PERSON_ONLY_REFUSAL = Object.freeze({
  code: "PERSON_ONLY",
  message:
    "approvals, grants, trust, pairing machines and letting one work here, running a task on another machine, file exports, what is typed into a widget and not yet saved, widget browser tokens, deleting conversations, installing packages and updates, sending a refused message again on another model, the map tile policy and its key, sending photos to an image service, which projects a package's instructions apply in, filing a product report, which decision provider answers Clark's decisions and its key, the execution policy and every other setting that widens what Clark may do, removing a copy a coding agent worked in, writing, changing or bringing back what Clark remembers, storing or removing a stored credential, which of two edits stays on a workspace scene, which code in their editor their next words mean, which of their screens they talk to, which version of a skill is in use, and what an unknown effect did are decided by the person on their own surface, not through a machine interface",
});

/** How each machine surface is named in a refusal, so the caller knows which one turned the request away. */
const MACHINE_SURFACE_NAMES: Readonly<Record<MachineSurface, string>> = Object.freeze({
  mcp: "the node's MCP server",
  relay: "the WebSocket relay",
  "cli-api": "`clarkcant api`",
});

/** Why a credential route is the person's, said on its own rather than as one item in the general list. */
const CREDENTIAL_REFUSAL_REASON =
  "storing or removing a stored credential is the person's decision: a key decides whose account the node acts on, so it is entered or removed in Settings on the person's own surface, not through a machine interface";

/**
 * The refusal one machine surface gives for one person-only route: which surface refused it and why.
 *
 * The code stays `PERSON_ONLY`, so a client that matches on it keeps working; the message names the surface, and a
 * credential route says why a key is the person's instead of repeating the whole list.
 */
export function personOnlyRefusal(
  surface: MachineSurface,
  method: string,
  path: string,
): { code: "PERSON_ONLY"; surface: MachineSurface; message: string } {
  const first = (path.split("?")[0] ?? "").split("/").find((segment) => segment !== "");
  const why = first === "credentials" ? CREDENTIAL_REFUSAL_REASON : PERSON_ONLY_REFUSAL.message;
  return {
    code: "PERSON_ONLY",
    surface,
    message: `${MACHINE_SURFACE_NAMES[surface]} refused ${method.toUpperCase()} ${path.split("?")[0] ?? ""}: ${why}`,
  };
}

/**
 * The node's own machine surfaces, by the marker each puts on a request it carries: `mcp` from an MCP tool, `relay`
 * from the WebSocket `request` frame, `cli-api` from `clarkcant api`. The marker travels in a header
 * (`MACHINE_SURFACE_HEADER`), never in a body. Any HTTP caller can send it, so it is only ever a reason to decide more
 * carefully, never a reason to allow something the person's own app could not do.
 */
export const MACHINE_SURFACES = ["mcp", "relay", "cli-api"] as const;
export type MachineSurface = (typeof MACHINE_SURFACES)[number];
export const MACHINE_SURFACE_HEADER = COMPOSER_SURFACE_HEADER;

/** The machine surface a header value names, or nothing for the person's app, another value or a list of them. */
export function machineSurfaceOf(marker: unknown): MachineSurface | undefined {
  return typeof marker === "string" && (MACHINE_SURFACES as readonly string[]).includes(marker) ? (marker as MachineSurface) : undefined;
}

/** What a widget instance can do to the files in its share, through the write routes below. */
export type WidgetArtifactWriteOperation = "create" | "write" | "finalize" | "attach" | "discard";

/**
 * Routes a machine surface reaches only through the execution policy.
 *
 * A widget instance's artifact writes — start a file, append a chunk, finalize it, attach it to the conversation,
 * discard it — are a widget's acts, and an AI client or a remote machine carrying the person's token could otherwise
 * make them as if it were the widget. They are not the person's decision the way an approval is, so they are not
 * person-only: on a machine surface each one is an effect like any other, decided by the execution policy
 * (`decideExecution`) and recorded in the audit log with the surface that carried it. The person's own app calls them
 * as before. Reading stays reachable everywhere; Save As and picking a file stay person-only (`isPersonOnlyRoute`).
 *
 * Segments are split the way the gateway and `isPersonOnlyRoute` split them, so another spelling of the same path is
 * classified the same way.
 */
export function policyGatedWidgetArtifactWrite(method: string, path: string): WidgetArtifactWriteOperation | undefined {
  const verb = method.toUpperCase();
  const segments = (path.split("?")[0] ?? "").split("/").filter((segment) => segment !== "");
  if (segments[0] !== "conversations" || segments[2] !== "widgets" || segments[4] !== "artifacts") return undefined;
  // POST /conversations/:id/widgets/:instanceId/artifacts
  if (segments.length === 5) return verb === "POST" ? "create" : undefined;
  // DELETE …/artifacts/:artifactId. `…/artifacts/pick` is person-only for POST and has no DELETE of its own.
  if (segments.length === 6) return verb === "DELETE" ? "discard" : undefined;
  if (segments.length !== 7 || verb !== "POST") return undefined;
  // POST …/artifacts/:artifactId/chunks | finalize | attach
  switch (segments[6]) {
    case "chunks":
      return "write";
    case "finalize":
      return "finalize";
    case "attach":
      return "attach";
    default:
      return undefined;
  }
}

/**
 * Set on every shell and agent process the node starts for a model to drive, and inherited by what they start.
 *
 * It only ever makes a command do less (`clarkcant web code` sends nothing when it finds it), so faking it gains nothing.
 * A process can remove it, so it is not a boundary against one that means to: a process that can read the node's token
 * can call the node without the CLI.
 */
export const AGENT_SHELL_VARIABLE = "CLARKCANT_AGENT_SHELL";
