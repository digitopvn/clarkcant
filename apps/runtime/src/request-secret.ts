import type { Instant } from "@clarkcant/contracts";
import { choosePackageSecret, packageConsumer } from "@clarkcant/core";
import type { ToolDefinition } from "@clarkcant/pi-adapter";
import {
  type Database,
  type SecretKind,
  getSecretMetadata,
  secretBackendFor,
  summarizeSecret,
} from "@clarkcant/storage";

import { MAX_SECRET_CONSUMERS, distinctConsumers } from "./application/credential-vault.ts";
import { fitHead } from "./card-text.ts";

/**
 * Asking the host for a secret, without ever holding one.
 *
 * This is the only sanctioned way an agent asks for a key, and it exists because the obvious way is wrong:
 * `ask_user_question` puts its answer into the conversation, and the conversation goes to the provider — so a key
 * typed there would be a key sent to a model. Here the value goes into the node's backend through a host-owned
 * form, and what comes back to the model is a name and a description.
 *
 * What the model learns is deliberately shaped. When the secret exists it gets `available` plus the metadata:
 * what it is for, which consumers may use it, and the injection policy. That is enough to pass `secretRef` to the
 * tool or command that needs it and not enough to leak it — there is no field in the answer that could carry a
 * value, which is a stronger statement than promising not to include one.
 */

/** How long a form stays open. The same quarter of an hour the approval card uses. */
export const SECRET_REQUEST_TTL_MS = 15 * 60_000;

export interface RequestSecretDeps {
  db: Database;
  principalId: string;
  newId: (prefix: string) => string;
  now: () => Instant;
  /** The node's own id, recorded on the card as the scope so a person knows which machine is asking. */
  nodeId?: string;
}

const KINDS: SecretKind[] = ["api-key", "token", "password", "webhook-secret", "other"];

/**
 * The package consumers among these whose package, as installed now, is not handed the stored value because it was
 * stored for another source listed under its id (`package-ownership.ts`). The form is how that one gets its own.
 */
function ofAnotherSource(deps: RequestSecretDeps, name: string, consumers: readonly string[]): string[] {
  const { nodeId } = deps;
  if (nodeId === undefined) return [];
  const prefix = packageConsumer("");
  return consumers.filter((consumer) => {
    if (!consumer.startsWith(prefix)) return false;
    const choice = choosePackageSecret(
      { db: deps.db, nodeId },
      { principalId: deps.principalId, packageId: consumer.slice(prefix.length), name },
    );
    return choice.use === "none" && choice.otherSource;
  });
}

/** `credentialCardBlockSchema`'s bounds: a field's name and label, the consumer list, and the purpose and description. */
const SECRET_NAME_MAX = 120;
const FIELD_LABEL_MAX = 200;
const CONSUMER_MAX = 200;
const CARD_PROSE_MAX = 1000;

export function createRequestSecretTool(deps: RequestSecretDeps): ToolDefinition {
  return {
    name: "request_secret",
    label: "Xin một khoá hoặc mật khẩu",
    description:
      "Ask the node for a secret by name — an API key, a token, a password. If the node already has it you are told " +
      "it is available, along with what it is for; if it does not, the user is shown a form. The value is never " +
      "returned to you and never enters this conversation, so do not try to read it: pass the name to whatever " +
      "needs it. Use this instead of ask_user_question whenever what you need is a secret, and never ask for one " +
      "in a normal question.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["name", "label", "description"],
      properties: {
        name: {
          type: "string",
          description: "The stable name the node stores it under, e.g. github_token. Lowercase, underscores.",
        },
        label: { type: "string", description: "What the person sees on the form, e.g. “GitHub token”." },
        description: { type: "string", description: "One or two sentences: what it is for and why now." },
        secretKind: {
          type: "string",
          enum: KINDS,
          description: "What kind of secret it is. Defaults to api-key.",
        },
        consumer: {
          type: "string",
          description:
            "Who will use it, e.g. command:gh or capability:github; comma-separate several (command:gh,command:git). " +
            "Recorded as the allowed consumers. A command consumer receives it in that one command's environment, via secretRef.",
        },
      },
    },
    promptSnippet: "request_secret — ask the host for a secret; the value is never returned to you",
    execute: async (params: Record<string, unknown>): Promise<{ text: string; hostCard?: Record<string, unknown> }> => {
      const name = typeof params.name === "string" ? params.name.trim() : "";
      if (name === "") return { text: "Cần một tên cho secret, ví dụ github_token." };
      const label = typeof params.label === "string" && params.label.trim() !== "" ? params.label.trim() : name;
      const description = typeof params.description === "string" ? params.description.trim() : "";
      const requestedKind = typeof params.secretKind === "string" ? params.secretKind : "";
      const kind: SecretKind = KINDS.includes(requestedKind as SecretKind) ? (requestedKind as SecretKind) : "api-key";
      const consumer = typeof params.consumer === "string" ? params.consumer.trim() : "";

      const metadata = getSecretMetadata(deps.db, deps.principalId, name);
      const backend = metadata === undefined ? undefined : secretBackendFor(deps.db, deps.principalId, metadata.backend);
      // Both halves have to be true. A metadata row whose value is gone is a secret that is not available, and
      // answering "available" for it would send a caller off to use something that does not exist. So would answering
      // it for a package that is not handed this value.
      if (
        metadata !== undefined &&
        backend?.has(metadata.backendRef) === true &&
        ofAnotherSource(deps, name, distinctConsumers(consumer)).length === 0
      ) {
        const summary = summarizeSecret(metadata);
        const barred = ofAnotherSource(deps, name, summary.allowedConsumers);
        return {
          text: [
            `${summary.name}: available.`,
            summary.description === "" ? "" : `Description: ${summary.description}`,
            `Allowed consumers: ${summary.allowedConsumers.length === 0 ? "(none listed)" : summary.allowedConsumers.join(", ")}`,
            `Injection policy: ${summary.injectionPolicy}`,
            barred.length === 0
              ? ""
              : `Khoá này được nhập cho một nguồn khác nên ${barred.join(", ")} không được dùng. Gọi lại request_secret với consumer đó để người dùng nhập khoá cho gói đang cài.`,
            // Said plainly, because the useful next step is the name and the tempting one is the value.
            `Bạn không cần giá trị: truyền secretRef "${summary.name}" cho tool hoặc lệnh cần dùng nó.`,
          ]
            .filter((line) => line !== "")
            .join("\n"),
        };
      }

      /*
       * The form sends the name and the consumers back, and the node stores the value under that name for exactly those
       * consumers, so neither may be shortened to fit the card: one too long is refused here, with the bound, before a
       * form exists. The consumers are listed once each, which is how the node records them.
       */
      if (name.length > SECRET_NAME_MAX) {
        return { text: `Tên secret dài ${name.length} ký tự, quá ${SECRET_NAME_MAX} ký tự. Dùng một tên ngắn hơn, ví dụ github_token.` };
      }
      const consumers = distinctConsumers(consumer);
      if (consumers.length > MAX_SECRET_CONSUMERS) {
        return {
          text: `Một secret ghi được tối đa ${MAX_SECRET_CONSUMERS} consumer; lần này có ${consumers.length}. Bớt consumer rồi gọi lại.`,
        };
      }
      const consumerList = consumers.join(",");
      if (consumerList.length > CONSUMER_MAX) {
        return {
          text: `Danh sách consumer dài ${consumerList.length} ký tự, quá ${CONSUMER_MAX} ký tự thẻ chứa được. Bớt consumer rồi gọi lại.`,
        };
      }

      const at = deps.now();
      // The label, the purpose and the description are only read, so a long one is shortened to what the card holds. The
      // description is also stored with the secret, and the node keeps the same thousand characters of it.
      const shownDescription = fitHead(description, CARD_PROSE_MAX);
      return {
        text:
          `Chưa có secret “${name}” trên máy này. Form nhập đã được mở cho người dùng, và giá trị họ nhập sẽ không ` +
          `đi vào hội thoại. Lượt này kết thúc ở đây — lượt sau hãy gọi lại request_secret để biết đã có hay chưa.`,
        hostCard: {
          type: "credential-card",
          owner: "host",
          requestId: deps.newId("cred"),
          purpose: fitHead(description === "" ? `Clark cần ${label}.` : description, CARD_PROSE_MAX),
          destination: "vault-node",
          fields: [{ name, label: fitHead(label, FIELD_LABEL_MAX), masked: true, hostOwned: true }],
          ...(shownDescription === "" ? {} : { description: shownDescription }),
          ...(consumerList === "" ? {} : { consumer: consumerList }),
          secretKind: kind,
          scope: deps.nodeId === undefined ? "node" : `node:${deps.nodeId}`,
          expiresAt: new Date(Date.parse(at) + SECRET_REQUEST_TTL_MS).toISOString() as Instant,
        },
      };
    },
  };
}
