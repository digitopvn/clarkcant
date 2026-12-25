import type { Instant } from "@clarkcant/contracts";
import {
  type InstalledSourceIdentity,
  mayReceive,
  type OwnershipDeps,
  packageConsumer,
  packageSourceAt,
  storingSource,
} from "@clarkcant/core";

/**
 * Which package source each opened secret form was asked for, so what is typed on it is not stored for another source
 * that has taken the package's id since (`package-ownership.ts`). Held in memory, like a pending account connection: a
 * value for a package from a form this node does not remember is refused, and asked for again.
 */
export interface SecretForms {
  /** Remember a form that was just opened for these consumers. */
  opened(form: { requestId: string; consumers: readonly string[]; at: Instant }): void;
  /** Why what was typed on a form may not be stored for these consumers; undefined when it may. */
  refusal(requestId: string, consumers: readonly string[]): { code: string; message: string } | undefined;
}

/** How many forms naming a package are remembered; the oldest is forgotten first. */
const REMEMBERED_FORMS = 200;

const PREFIX = packageConsumer("");

interface AskedFor {
  source: InstalledSourceIdentity | undefined;
  at: Instant;
}

export function createSecretForms(deps: OwnershipDeps): SecretForms {
  const forms = new Map<string, Map<string, AskedFor>>();
  const packagesIn = (consumers: readonly string[]): string[] =>
    consumers.filter((consumer) => consumer.startsWith(PREFIX)).map((consumer) => consumer.slice(PREFIX.length));

  return {
    opened({ requestId, consumers, at }) {
      const asked = new Map(packagesIn(consumers).map((packageId) => [packageId, { source: storingSource(deps, packageId), at }]));
      if (asked.size === 0) return;
      forms.set(requestId, asked);
      const oldest = forms.keys().next().value;
      if (forms.size > REMEMBERED_FORMS && oldest !== undefined) forms.delete(oldest);
    },

    refusal(requestId, consumers) {
      for (const packageId of packagesIn(consumers)) {
        const asked = forms.get(requestId)?.get(packageId);
        if (asked === undefined) {
          return { code: "SECRET_FORM_CLOSED", message: "this node no longer has the form this was typed on; ask for the key again" };
        }
        // What was asked for while only folder installs had been there goes where a value stored then would.
        const owner =
          asked.source === undefined || asked.source.kind === "local"
            ? (packageSourceAt(deps, packageId, asked.at) ?? asked.source)
            : asked.source;
        if (!mayReceive(owner, storingSource(deps, packageId))) {
          return {
            code: "SECRET_SOURCE_CHANGED",
            message: "the package has been installed from another source since this form was opened; ask for the key again",
          };
        }
      }
      return undefined;
    },
  };
}
