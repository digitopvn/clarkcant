import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it } from "vitest";
import { DEFAULT_EXECUTION_POLICY_CONFIG, type Instant, isPersonOnlyAppIntent, isPersonOnlyRoute } from "@clarkcant/contracts";
import { setPreference } from "@clarkcant/core";
import { type Database, MIGRATIONS, createConversation, getConversation, insertAttachment, insertBrokerArtifact, listSessionFiles, migrate, openDatabase, transaction, upsertSessionFile } from "@clarkcant/storage";
import { decideAppIntent, mintConfirmation, consumeConfirmation } from "../src/app-intents.ts";
import { deleteConversation, grantConversationDeletion } from "../src/application/conversation-delete.ts";
import { writeBlob } from "../src/blobs.ts";
import { releaseConversationAttachments } from "../src/attachments.ts";
import { sweepConversationFileCleanup } from "../src/conversation-file-cleanup.ts";
import { beginActionRun, endActionRun } from "../src/application/action-runs.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

const AT = "2026-09-30T09:00:00.000Z" as Instant;
let db: Database;
let dir: string;
let now: Instant;
const id = "conv_delete";
const owner = "prin_owner";
const nodeId = "node_local";
const deps = () => ({db, dataDir: dir, nodeId, principalId: owner, now: () => now, newId: (prefix: string) => `${prefix}_test`});
const mint = (intent: Parameters<typeof mintConfirmation>[1]["intent"]) => mintConfirmation(deps(), {principalId: owner, intent, source: "chat"});
const remove = (deletionPermit?: string) => deleteConversation(deps(), {conversationId: id, locale: "en", mint, ...(deletionPermit === undefined ? {} : {deletionPermit})});
function policy(mode: "ask" | "guarded" | "autonomous", deny = false) {
  setPreference(deps(), {principalId: owner, key: "execution.policy", scope: "global", source: "user", value: {...DEFAULT_EXECUTION_POLICY_CONFIG, mode, rules: deny ? [{effectCategory: "destructive", decision: "deny"}] : []}});
}
function attachment(name = "att_1", conversationId = id, content = "real retained bytes") {
  const bytes = new TextEncoder().encode(content);
  const blob = writeBlob({dataDir: dir, bytes, extension: "txt"});
  insertAttachment(db, {attachmentId: name, principalId: owner, conversationId, filename: "note.txt", mime: "text/plain", kind: "text", sizeBytes: bytes.length, sha256: blob.digest, blobPath: blob.blobPath, createdAt: AT});
  return blob;
}
function artifact() {
  const bytes = new TextEncoder().encode("widget's finalized file, never attached");
  const blob = writeBlob({dataDir: dir, bytes, extension: "txt"});
  insertBrokerArtifact(db, {artifactId: "art_final", ownerPrincipalId: owner, kind: "finalized", state: "sealed", conversationId: id, instanceId: "wi_private", name: "final.txt", mimeType: "text/plain", sizeBytes: bytes.length, digest: blob.digest, blobPath: blob.blobPath, stagingRef: undefined, createdAt: AT, expiresAt: undefined, originNodeId: nodeId});
  return blob;
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-delete-")); db = openDatabase({path: ":memory:"}); migrate(db); now = AT;
  createConversation(db, {conversationId: id, homeNodeId: nodeId, at: AT}); policy("autonomous");
});
afterEach(async () => { db.close(); await removeTestDirectory(dir); });

it("releases attachments and finalized unattached widget files only after commit, preserving shared bytes", () => {
  const shared = attachment(); const exclusive = artifact();
  createConversation(db, {conversationId: "conv_kept", homeNodeId: nodeId, at: AT}); attachment("att_shared", "conv_kept");
  const result = remove();
  expect(result).toMatchObject({deleted: true, attachments: 1, artifacts: 1, pendingFiles: 0});
  expect(getConversation(db, id)).toBeUndefined(); expect(getConversation(db, "conv_kept")).toBeDefined();
  expect(existsSync(shared.blobPath)).toBe(true); expect(existsSync(exclusive.blobPath)).toBe(false);
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

it.each(["artifacts", "conversations"])("rolls back rows and bytes when deletion fails at %s", (table) => {
  const a = attachment(); const b = artifact();
  db.exec(`CREATE TRIGGER fail_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT,'disk fault'); END`);
  expect(remove()).toMatchObject({deleted: false, decision: {kind: "refused"}});
  expect(getConversation(db, id)).toBeDefined();
  expect(db.prepare("SELECT * FROM attachments").all()).toHaveLength(1); expect(db.prepare("SELECT * FROM artifacts").all()).toHaveLength(1);
  expect(db.prepare("SELECT * FROM conversation_file_cleanup").all()).toHaveLength(0);
  expect(existsSync(a.blobPath)).toBe(true); expect(existsSync(b.blobPath)).toBe(true);
});

it("removes the four restrictive foreign-key owners and their private widget without turning off foreign keys", () => {
  db.prepare("INSERT INTO tasks(task_id,conversation_id,home_node_id,state,disposition,revision,goal,created_at,updated_at) VALUES (?,?,?,'cancelled','done',1,'completed work',?,?)").run("task_done", id, nodeId, AT, AT);
  db.prepare("INSERT INTO widget_instances(instance_id,definition_id,definition_version,package_digest,owner_node_id,owner_principal_id,revision,presentation_revision,data_revision,action_binding_revision,lifecycle,document,updated_at) VALUES ('wi_private','clarkcant.table@1','1.0.0','digest',?,?,1,1,1,1,'active','{}',?)").run(nodeId, owner, AT);
  db.prepare("INSERT INTO pins(pin_id,conversation_id,instance_id,display_mode,position,refresh_policy,created_at) VALUES ('pin_delete',?,'wi_private','expanded',0,'manual',?)").run(id, AT);
  db.prepare("INSERT INTO messages(message_id,conversation_id,role,author_node_id,delivery,document,sequence,created_at) VALUES ('msg_delete',?,'user',?,'delivered','{}',1,?)").run(id, nodeId, AT);
  artifact();
  expect(remove()).toMatchObject({deleted: true});
  for (const table of ["conversations", "conversation_authority", "tasks", "pins", "messages", "widget_instances"]) expect(db.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("reports locked bytes as pending and retries the durable cleanup without resurrecting deleted rows", () => {
  const a = attachment(); rmSync(a.blobPath); mkdirSync(a.blobPath);
  expect(remove()).toMatchObject({deleted: true, pendingFiles: 1});
  expect(getConversation(db, id)).toBeUndefined(); expect(existsSync(a.blobPath)).toBe(true);
  rmdirSync(a.blobPath); writeFileSync(a.blobPath, "released lock");
  expect(sweepConversationFileCleanup(deps())).toEqual({pending: 0}); expect(existsSync(a.blobPath)).toBe(false);
});

it("counts a session file it cannot remove yet as pending, and keeps its row until the file is gone", () => {
  const path = join(dir, "sessions", "one.jsonl"); mkdirSync(join(path, "held"), {recursive: true});
  upsertSessionFile(db, {sessionId: "sess_one", nodeId, principalId: owner, taskId: undefined, conversationId: id, path, byteSize: 0, ingestCursor: 0, lastIngestedAt: undefined, createdAt: AT, updatedAt: AT});
  const result = remove();
  expect(result).toMatchObject({deleted: true, pendingFiles: 1});
  if (result.deleted) expect(result.readBack).not.toContain("session logs");
  expect(listSessionFiles(db)).toHaveLength(1);
  rmSync(path, {recursive: true}); writeFileSync(path, "released lock");
  expect(sweepConversationFileCleanup(deps())).toEqual({pending: 0});
  expect(existsSync(path)).toBe(false); expect(listSessionFiles(db)).toEqual([]);
});

it("finds a session file by the path another system wrote down, never leaves its own folder, and says when one names no file", () => {
  const sessions = join(dir, "sessions"); mkdirSync(sessions, {recursive: true});
  const outside = join(dir, "identity.json"); writeFileSync(outside, "kept");
  const kept = (sessionId: string, path: string) => upsertSessionFile(db, {sessionId, nodeId, principalId: owner, taskId: undefined, conversationId: id, path, byteSize: 0, ingestCursor: 0, lastIngestedAt: undefined, createdAt: AT, updatedAt: AT});
  const written = {
    drive: "C:\\Users\\an\\.clarkcant\\sessions\\drive.jsonl",
    share: "\\\\may-nha\\clark\\sessions\\share.jsonl",
    slashes: "D:/clark/sessions/slashes.jsonl",
    climbs: "C:\\clark\\sessions\\..\\..\\climbs.jsonl",
    earlier: "/home/an/.clarkcant/sessions/earlier.jsonl",
  };
  for (const [name, path] of Object.entries(written)) { writeFileSync(join(sessions, `${name}.jsonl`), "said here"); kept(`sess_${name}`, path); }
  kept("sess_up", "C:\\clark\\sessions\\.."); kept("sess_root", "C:\\");
  const result = remove();
  expect(result).toMatchObject({deleted: true, pendingFiles: 2});
  if (result.deleted) expect(result.readBack).toContain("2 files are queued for cleanup");
  expect(readdirSync(sessions)).toEqual([]);
  expect(readFileSync(outside, "utf8")).toBe("kept");
  expect(listSessionFiles(db).map(({sessionId}) => sessionId).toSorted()).toEqual(["sess_root", "sess_up"]);
});

it("keeps data while a widget action is aborting or a model turn still holds the conversation", () => {
  attachment();
  const controller = beginActionRun({invocationId: "inv_delete", conversationId: id});
  try {
    controller?.abort();
    expect(remove()).toMatchObject({deleted: false, decision: {kind: "refused"}});
  } finally { endActionRun("inv_delete"); }
  expect(deleteConversation({...deps(), runningConversations: () => [id]}, {conversationId: id, locale: "en", mint})).toMatchObject({deleted: false});
  expect(getConversation(db, id)).toBeDefined(); expect(remove()).toMatchObject({deleted: true});
});

it("does not let the standalone release helper unlink files inside a caller's transaction", () => {
  const a = attachment();
  expect(() => transaction(db, () => releaseConversationAttachments({...deps(), conversationId: id}))).toThrow("wait for commit");
  expect(existsSync(a.blobPath)).toBe(true); expect(db.prepare("SELECT * FROM attachments").all()).toHaveLength(1);
});

it("asks through policy, keeps data on denial, and spends a principal-bound permission exactly once", () => {
  policy("guarded"); attachment();
  const first = remove(); expect(first).toMatchObject({deleted: false, decision: {kind: "needs-confirmation"}});
  if (first.deleted || first.decision.kind !== "needs-confirmation") throw new Error("missing policy question");
  const outcome = consumeConfirmation(deps(), {principalId: owner, token: first.decision.confirmationToken});
  if (!outcome.ok) throw new Error("missing confirmation");
  const granted = grantConversationDeletion(deps(), outcome.intent, "en");
  if (granted.kind !== "intent") throw new Error("missing permit");
  const permit = granted.intent.deletionPermit;
  expect(deleteConversation({...deps(), principalId: "prin_other"}, {conversationId: id, locale: "en", mint, deletionPermit: permit!})).toMatchObject({deleted: false});
  expect(remove(permit)).toMatchObject({deleted: true});
  expect(db.prepare("SELECT consumed_at FROM conversation_delete_permissions").get()).toMatchObject({consumed_at: AT});
  expect(remove(permit)).toMatchObject({deleted: false});
});

it.each(["expired", "wrong-target", "tightened-policy"])("keeps all data with a %s permission", (reason) => {
  policy("ask"); attachment();
  const granted = grantConversationDeletion(deps(), {kind: "conversation.delete", conversationId: reason === "wrong-target" ? "conv_other" : id}, "en");
  if (reason === "wrong-target") {
    expect(granted.kind).toBe("refused");
    createConversation(db, {conversationId: "conv_other", homeNodeId: nodeId, at: AT});
    const other = grantConversationDeletion(deps(), {kind: "conversation.delete", conversationId: "conv_other"}, "en");
    if (other.kind !== "intent") throw new Error("missing permit");
    expect(remove(other.intent.deletionPermit)).toMatchObject({deleted: false});
  }
  else {
    if (granted.kind !== "intent") throw new Error("missing permit");
    if (reason === "expired") now = "2026-09-30T09:03:00.000Z" as Instant;
    else policy("autonomous", true);
    expect(remove(granted.intent.deletionPermit)).toMatchObject({deleted: false});
  }
  expect(getConversation(db, id)).toBeDefined(); expect(db.prepare("SELECT * FROM attachments").all()).toHaveLength(1);
});

it.each(["chat", "voice"] as const)("binds the %s command to the current conversation and asks the same policy", (source) => {
  policy("guarded");
  const decision = decideAppIntent(deps(), {principalId: owner, conversationId: id as never, request: {text: "delete this conversation", source}}, mint);
  expect(decision).toMatchObject({kind: "needs-confirmation", intent: {kind: "conversation.delete", conversationId: id}});
});

it("refuses agent intents and machine relays, including alternate path segmentation", () => {
  expect(isPersonOnlyAppIntent("conversation.delete")).toBe(true);
  for (const path of ["/conversations/conv_delete/delete", "//conversations//conv_delete//delete?x=1"]) expect(isPersonOnlyRoute("POST", path)).toBe(true);
  for (const source of ["agent", "voice-agent"] as const) expect(decideAppIntent(deps(), {principalId: owner, conversationId: id as never, request: {text: "delete this conversation", source}}, mint)).toMatchObject({kind: "refused"});
});

it("upgrades a populated schema 38 without rewriting applied migrations or disabling foreign keys", () => {
  const legacy = openDatabase({path: ":memory:"}); migrate(legacy, MIGRATIONS.slice(0, 38));
  createConversation(legacy, {conversationId: id, homeNodeId: nodeId, at: AT});
  expect(migrate(legacy).applied).toEqual([39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71]); expect(getConversation(legacy, id)).toBeDefined();
  expect(legacy.prepare("PRAGMA foreign_keys").get()).toMatchObject({foreign_keys: 1}); legacy.close();
});

it("removes what was kept beside its approvals and the permissions given for it alone", () => {
  createConversation(db, {conversationId: "conv_kept", homeNodeId: nodeId, at: AT});
  db.prepare("INSERT INTO tasks(task_id,conversation_id,home_node_id,state,disposition,revision,goal,created_at,updated_at) VALUES ('task_done',?,?,'cancelled','done',1,'goal',?,?)").run(id, nodeId, AT, AT);
  const approval = (approvalId: string, taskId: string | null) => {
    db.prepare("INSERT INTO approvals(approval_id,task_id,operation_digest,operation_description,effect_category,decider,decision,requested_at,expires_at) VALUES (?,?,'d','run a command','local-write','user','pending',?,?)").run(approvalId, taskId, AT, AT);
    db.prepare("INSERT INTO permission_grant_offers(approval_id,principal_id,document) VALUES (?,?,'{}')").run(approvalId, owner);
    db.prepare("INSERT INTO approval_intents(approval_id,goal) VALUES (?,'goal text')").run(approvalId);
  };
  const card = (conversationId: string, approvalId: string) => db.prepare("INSERT INTO messages(message_id,conversation_id,role,author_node_id,delivery,document,sequence,created_at) VALUES (?,?,'assistant',?,'delivered',?,1,?)")
    .run(`msg_${approvalId}`, conversationId, nodeId, JSON.stringify({blocks: [{type: "approval-card", approvalId}]}), AT);
  approval("appr_task", "task_done"); approval("appr_card", null); approval("appr_kept", null);
  // Only a card names an approval: the same key elsewhere in a message leaves that approval alone.
  db.prepare("INSERT INTO messages(message_id,conversation_id,role,author_node_id,delivery,document,sequence,created_at) VALUES ('msg_quote',?,'assistant',?,'delivered',?,9,?)")
    .run(id, nodeId, JSON.stringify({blocks: [{type: "text", approvalId: "appr_kept"}]}), AT);
  card(id, "appr_card"); card("conv_kept", "appr_kept");
  const grant = (grantId: string, conversationId?: string) => db.prepare("INSERT INTO permission_grants(grant_id,principal_id,document,created_at) VALUES (?,?,?,?)")
    .run(grantId, owner, JSON.stringify(conversationId === undefined ? {} : {conversationId}), AT);
  grant("perm_here", id); grant("perm_elsewhere", "conv_kept"); grant("perm_standing");

  expect(remove()).toMatchObject({deleted: true});
  for (const table of ["approvals", "approval_intents", "permission_grant_offers"]) {
    expect(db.prepare(`SELECT approval_id FROM ${table}`).all()).toEqual([{approval_id: "appr_kept"}]);
  }
  expect(db.prepare("SELECT grant_id FROM permission_grants ORDER BY grant_id").all()).toEqual([{grant_id: "perm_elsewhere"}, {grant_id: "perm_standing"}]);
});
