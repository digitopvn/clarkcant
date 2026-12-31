import type { Instant, TurnOrigin } from "@clarkcant/contracts";
import { choosePackageSecret, packageConsumer } from "@clarkcant/core";
import type { ToolDefinition } from "@clarkcant/pi-adapter";
import {
  type Database,
  type SecretKind,
  getSecretMetadata,
  secretBackendFor,
  summarizeSecret,
} from "@clarkcant/storage";

import { MAX_SECRET_CONSUMERS, distinctConsumers, hostOwnedRefusal } from "./application/credential-vault.ts";
import { fitHead } from "./card-text.ts";
import { refusesConsumer } from "./secret-broker.ts";
import type { SecretForms } from "./secret-forms.ts";
import { refused } from "./tool-outcome.ts";

/**
 * Asking the host for a secret, without ever holding one.
 *
 * This is the only sanctioned way an agent asks for a key, and it exists because the obvious way is wrong:
 * `ask_user` puts its answer into the conversation, and the conversation goes to the provider — so a key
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
  /** Who asked for the turn this runs in, read at call time and written on the card. */
  origin?: () => TurnOrigin | undefined;
  /** Where a form that names a package is remembered. Without it, what is typed on such a form is refused. */
  forms?: Pick<SecretForms, "opened">;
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
      "Ask the node for a secret by name — an API key, a token, a password. If the node already has it and the " +
      "consumer may use it you are told it is available, along with what it is for; otherwise the user is shown a form. The value is never " +
      "returned to you and never enters this conversation, so do not try to read it: pass the name to whatever " +
      "needs it. Use this instead of ask_user whenever what you need is a secret, and never ask for one " +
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
      if (name === "") return refused("SECRET_NAME_REQUIRED", "This needs a name for the secret, such as github_token.", "Call again with `name`.");
      const label = typeof params.label === "string" && params.label.trim() !== "" ? params.label.trim() : name;
      const description = typeof params.description === "string" ? params.description.trim() : "";
      const requestedKind = typeof params.secretKind === "string" ? params.secretKind : "";
      const kind: SecretKind = KINDS.includes(requestedKind as SecretKind) ? (requestedKind as SecretKind) : "api-key";
      const consumer = typeof params.consumer === "string" ? params.consumer.trim() : "";

      const metadata = getSecretMetadata(deps.db, deps.principalId, name);
      const backend = metadata === undefined ? undefined : secretBackendFor(deps.db, deps.principalId, metadata.backend);
      const asked = distinctConsumers(consumer);
      // Both halves have to be true. A metadata row whose value is gone is a secret that is not available, and
      // answering "available" for it would send a caller off to use something that does not exist.
      const stored = metadata !== undefined && backend?.has(metadata.backendRef) === true ? metadata : undefined;
      // So would answering it to a consumer the broker would refuse: entering the key again is how that one gets it.
      const barredNames = stored === undefined ? [] : asked.filter((entry) => refusesConsumer(deps, name, entry));
      if (stored !== undefined && barredNames.length === 0) {
        const summary = summarizeSecret(stored);
        const barred = ofAnotherSource(deps, name, summary.allowedConsumers);
        return {
          text: [
            `${summary.name}: available.`,
            summary.description === "" ? "" : `Description: ${summary.description}`,
            `Allowed consumers: ${summary.allowedConsumers.length === 0 ? "(none listed)" : summary.allowedConsumers.join(", ")}`,
            `Injection policy: ${summary.injectionPolicy}`,
            barred.length === 0
              ? ""
              : `This key was entered for another source, so ${barred.join(", ")} may not use it. Call request_secret again with that consumer so the user can enter the key for the installed package.`,
            // Said plainly, because the useful next step is the name and the tempting one is the value.
            `You do not need the value: pass secretRef "${summary.name}" to the tool or command that needs it.`,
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
        return refused("SECRET_NAME_TOO_LONG", `The secret name has ${name.length} characters, over ${SECRET_NAME_MAX}.`, "Use a shorter name, such as github_token.");
      }
      const forPackage = asked.some((entry) => entry.startsWith(packageConsumer("")));
      const isCommand = (entry: string): boolean => entry.startsWith("command:");
      if (stored !== undefined) {
        const hostOwned = hostOwnedRefusal(name, [...stored.allowedConsumers, ...asked]);
        if (hostOwned !== undefined) {
          return refused("SECRET_HOST_OWNED", `“${name}” is stored but ${barredNames.join(", ")} may not use it, and this form cannot save that key: ${hostOwned.message}`, "Use another name, or tell the user.");
        }
        // A command takes the key as an environment variable and a package's service as a request header. One stored
        // value is only one of the two, so no form could satisfy both, and opening one would only ask again.
        if (forPackage && asked.some(isCommand)) {
          return refused("SECRET_CONSUMER_CONFLICT", `“${name}” is stored but ${barredNames.join(", ")} may not use it: one key cannot go both into a command's environment and into a package's request header.`, "Call request_secret with one kind of consumer only.");
        }
      }
      // What is typed replaces the stored list, so those who could use the key before are named again. A package left out
      // keeps its own value (`keepReplacedPackageSecrets`), and a package asking cannot share the key with a command.
      const before = stored?.allowedConsumers.filter((entry) => !entry.startsWith(packageConsumer(""))) ?? [];
      const dropped = forPackage ? before.filter(isCommand) : [];
      const consumers = distinctConsumers([...before.filter((entry) => !dropped.includes(entry)), ...asked].join(","));
      if (consumers.length > MAX_SECRET_CONSUMERS) {
        return refused("TOO_MANY_CONSUMERS", `A secret records at most ${MAX_SECRET_CONSUMERS} consumers; this would be ${consumers.length}.`, "Name fewer consumers and call again.");
      }
      const consumerList = consumers.join(",");
      if (consumerList.length > CONSUMER_MAX) {
        return refused("CONSUMER_LIST_TOO_LONG", `The consumer list has ${consumerList.length} characters, over the ${CONSUMER_MAX} a card holds.`, "Name fewer consumers and call again.");
      }

      const at = deps.now();
      // The label, the purpose and the description are only read, so a long one is shortened to what the card holds. The
      // description is also stored with the secret, and the node keeps the same thousand characters of it.
      const shownDescription = fitHead(description, CARD_PROSE_MAX);
      const requestId = deps.newId("cred");
      deps.forms?.opened({ requestId, consumers, at });
      return {
        text: [
          stored === undefined
            ? `There is no secret “${name}” on this machine yet.`
            : `The secret “${name}” exists but ${barredNames.join(", ")} may not use it yet, so the user has to enter the key again. Tell them why.`,
          dropped.length === 0 ? "" : `Once it is entered again, ${dropped.join(", ")} can no longer use this key.`,
          `A form was opened for the user, and what they type does not enter the conversation. This turn ends here; in a later turn call request_secret again to see whether it is there.`,
        ]
          .filter((line) => line !== "")
          .join(" "),
        hostCard: {
          type: "credential-card",
          owner: "host",
          requestId,
          ...(deps.origin === undefined ? {} : { origin: deps.origin() ?? "person" }),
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
