import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Instant } from "@clarkcant/contracts";
import {
  type Database,
  nodeStoreSecretBackend,
  openDatabase,
  migrate,
  putSecretMetadata,
} from "@clarkcant/storage";

import { storeCredentialFields } from "../src/application/credential-vault.ts";
import { createRequestSecretTool } from "../src/request-secret.ts";
import { createSecretBroker } from "../src/secret-broker.ts";

/**
 * Asking for a secret.
 *
 * The assertions that matter are negative ones. A model that can read a value can put it in a tool call, a
 * summary or a message, and every one of those goes to the provider — so what this tool returns must have no room
 * for a value at all, not merely a promise not to include one.
 */
const AT = "2026-09-19T10:00:00.000Z" as Instant;
const SECRET_VALUE = "fixture-value-that-must-not-appear";

let dir: string;
let db: Database;
let counter = 0;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-request-secret-"));
  db = openDatabase({ path: join(dir, "node.sqlite") });
  migrate(db);
  counter = 0;
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function tool(): ReturnType<typeof createRequestSecretTool> {
  return createRequestSecretTool({
    db,
    principalId: "owner_1",
    newId: (prefix) => {
      counter += 1;
      return `${prefix}_${counter}`;
    },
    now: () => AT,
    nodeId: "node_local",
  });
}

function seedMetadata(): void {
  putSecretMetadata(db, {
    secretId: "secret_github_token",
    principalId: "owner_1",
    name: "github_token",
    description: "GitHub PAT dùng cho git push và GitHub API",
    kind: "token",
    backend: "node-store",
    backendRef: "github_token",
    allowedConsumers: ["command:git"],
    injectionPolicy: "tool-only",
    at: AT,
  });
}

describe("when the node does not have it", () => {
  it("opens a host-owned form and says the value will not be in the conversation", async () => {
    const answer = await tool().execute({
      name: "github_token",
      label: "GitHub token",
      description: "Cần để push code lên GitHub.",
      secretKind: "token",
      consumer: "command:git",
    });

    expect(answer.hostCard?.type).toBe("credential-card");
    expect(answer.hostCard).toMatchObject({
      destination: "vault-node",
      consumer: "command:git",
      scope: "node:node_local",
      purpose: "Cần để push code lên GitHub.",
    });
    // The field is masked and host-owned, which is what keeps the typed value out of the timeline.
    expect(answer.hostCard?.fields).toEqual([
      { name: "github_token", label: "GitHub token", masked: true, hostOwned: true },
    ]);
    expect(answer.text).toContain("does not enter the conversation");
  });

  it("asks for a name before it asks a person for anything", async () => {
    const answer = await tool().execute({ label: "Không tên", description: "x" });
    expect(answer.hostCard).toBeUndefined();
    expect(answer.text).toContain("name for the secret");
  });
});

describe("when the node already has it", () => {
  it("says available, describes it, and returns no value", async () => {
    seedMetadata();
    nodeStoreSecretBackend(db, "owner_1").write("github_token", SECRET_VALUE, AT);

    const answer = await tool().execute({ name: "github_token", label: "GitHub token", description: "x" });

    expect(answer.text).toContain("github_token: available.");
    expect(answer.text).toContain("GitHub PAT dùng cho git push và GitHub API");
    expect(answer.text).toContain("command:git");
    // The negative assertion, and the reason this tool exists: nothing in the answer could carry a value.
    expect(answer.text).not.toContain(SECRET_VALUE);
    expect(JSON.stringify(answer)).not.toContain(SECRET_VALUE);
    expect(answer.hostCard).toBeUndefined();
  });

  it("does not claim available when the metadata outlived the value", async () => {
    // A deleted credential whose row was left behind. Answering `available` here would send a caller off to use
    // something that is not there, and the failure would surface far from its cause.
    seedMetadata();
    const answer = await tool().execute({ name: "github_token", label: "GitHub token", description: "x" });
    expect(answer.text).not.toContain("available");
    expect(answer.hostCard?.type).toBe("credential-card");
  });

  it("tells the model to pass the name rather than the value", async () => {
    seedMetadata();
    nodeStoreSecretBackend(db, "owner_1").write("github_token", SECRET_VALUE, AT);
    const answer = await tool().execute({ name: "github_token", label: "GitHub token", description: "x" });
    expect(answer.text).toContain('secretRef "github_token"');
  });
});

describe("when the node has it but not for who is asking", () => {
  const ask = (consumer: string, name = "github_token") =>
    tool().execute({ name, label: "GitHub token", description: "x", secretKind: "token", consumer });

  function store(consumers: string): void {
    const stored = storeCredentialFields(
      { db, ownerPrincipalId: "owner_1", nodeId: "node_local", newId: (prefix) => `${prefix}_stored` },
      [{ name: "github_token", value: SECRET_VALUE, consumer: consumers }],
    );
    expect(stored.ok).toBe(true);
  }

  const broker = () => createSecretBroker({ db, principalId: "owner_1", nodeId: "node_local", now: () => AT });

  it("opens the form for those who could already use it and the one asking, so both can afterwards", async () => {
    store("command:gh");

    const answer = await ask("command:git");

    expect(answer.text).not.toContain("available");
    expect(answer.text).toContain("command:git");
    expect(answer.hostCard).toMatchObject({ type: "credential-card", consumer: "command:gh,command:git" });
    expect(JSON.stringify(answer)).not.toContain(SECRET_VALUE);

    store(answer.hostCard?.consumer as string);
    for (const consumer of ["command:gh", "command:git"]) {
      expect(broker().environmentFor({ name: "github_token", consumer }, "GH_TOKEN")).toMatchObject({ ok: true });
    }
    expect((await ask("command:git")).text).toContain("github_token: available.");
  });

  it("says available to a consumer that is already allowed", async () => {
    store("command:gh,command:git");
    const answer = await ask("command:git,command:gh");
    expect(answer.text).toContain("github_token: available.");
    expect(answer.hostCard).toBeUndefined();
  });

  it("opens the form when a command is asking for a key that cannot reach a command's environment", async () => {
    // Entered with no consumer named: anyone may use it, but only inside a call, never as an environment variable.
    store("");
    expect(broker().environmentFor({ name: "github_token", consumer: "command:gh" }, "GH_TOKEN")).toMatchObject({
      ok: false,
      code: "EXPOSURE_NOT_ALLOWED",
    });

    const answer = await ask("command:gh");

    expect(answer.hostCard).toMatchObject({ consumer: "command:gh" });
  });

  it("opens a package's form without the commands, and says they lose the key", async () => {
    // One stored value is either an environment variable or a request header, and a package's service takes only the latter.
    store("command:gh");

    const answer = await ask("package:notes");

    expect(answer.hostCard).toMatchObject({ consumer: "package:notes" });
    expect(answer.text).toContain("command:gh");
  });

  it("does not open a form again and again for a command and a package asking together", async () => {
    store("command:gh,package:notes");

    const answer = await ask("command:gh,package:notes");

    expect(answer.hostCard).toBeUndefined();
    expect(answer.text).not.toContain("available");
    expect(answer.text).toContain("package:notes");
  });

  it("sends the person to Settings for a key only Settings may store", async () => {
    nodeStoreSecretBackend(db, "owner_1").write("maps:tiles", SECRET_VALUE, AT);
    putSecretMetadata(db, {
      secretId: "secret_tiles",
      principalId: "owner_1",
      name: "maps:tiles",
      description: "",
      kind: "api-key",
      backend: "node-store",
      backendRef: "maps:tiles",
      allowedConsumers: ["maps:tiles@https://tiles.example.com"],
      injectionPolicy: "http-header",
      at: AT,
    });

    const answer = await ask("command:curl", "maps:tiles");

    expect(answer.hostCard).toBeUndefined();
    expect(answer.text).not.toContain("available");
    expect(answer.text).toContain("Settings");
  });
});
