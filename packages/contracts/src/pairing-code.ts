import { z } from "zod";

import { type PairInvite, pairInviteSchema } from "./nodelink.ts";

/**
 * An invitation to pair two machines, as one piece of text a person can copy from one screen to the other.
 *
 * It carries where the first machine is, which key it has and the single-use id it gave out: everything the second one
 * needs to introduce itself, and nothing that opens anything. It still names an address and lets whoever holds it first
 * ask to be paired, so it is shown once on the screen that made it, is typed into the other, and is never put in a
 * conversation, a log or a command line.
 */

export const PAIRING_CODE_PREFIX = "clark-pair-";

/** Longer than any code this module makes: an address of 500 characters and a fingerprint of 400. */
const PAIRING_CODE_MAX = 4096;

export type PairingCode = Pick<PairInvite, "inviteId" | "issuerNodeId" | "endpoint" | "fingerprint" | "expiresAt">;

const carriedSchema = z.tuple([
  z.literal(1),
  pairInviteSchema.shape.inviteId,
  pairInviteSchema.shape.issuerNodeId,
  pairInviteSchema.shape.endpoint,
  pairInviteSchema.shape.fingerprint,
  pairInviteSchema.shape.expiresAt,
]);

export function encodePairingCode(code: PairingCode): string {
  const bytes = new TextEncoder().encode(JSON.stringify([1, code.inviteId, code.issuerNodeId, code.endpoint, code.fingerprint, code.expiresAt]));
  const text = btoa(String.fromCharCode(...bytes));
  return `${PAIRING_CODE_PREFIX}${text.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")}`;
}

/** The invitation a pasted text carries, or `undefined` for anything else. Line breaks a terminal put in are dropped. */
export function decodePairingCode(pasted: string): PairingCode | undefined {
  const text = pasted.replace(/\s+/gu, "");
  if (!text.startsWith(PAIRING_CODE_PREFIX) || text.length > PAIRING_CODE_MAX) return undefined;
  let carried: unknown;
  try {
    const binary = atob(text.slice(PAIRING_CODE_PREFIX.length).replaceAll("-", "+").replaceAll("_", "/"));
    carried = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0))));
  } catch {
    return undefined;
  }
  const read = carriedSchema.safeParse(carried);
  if (!read.success) return undefined;
  const [, inviteId, issuerNodeId, endpoint, fingerprint, expiresAt] = read.data;
  return { inviteId, issuerNodeId, endpoint, fingerprint, expiresAt };
}

/* ------------------------------------------------------------------ *
 * What the pairing routes answer the person's own app
 * ------------------------------------------------------------------ */

/** One machine this one knows: `trustedAt` is null until a person confirmed it here. */
export const pairedMachineSchema = z.object({
  nodeId: z.string().min(1),
  label: z.string().min(1).nullable(),
  endpoint: z.string(),
  fingerprint: z.string().min(1),
  /**
   * What the person compares with the other screen: made from everything the two machines sent each other, so it differs
   * when anything was changed on the way. Null when the other one runs a version that does not take part in it. A
   * confirmation has to say which number was compared wherever there is one.
   */
  comparison: z.string().regex(/^\d{4}(?: \d{4}){4}$/u).nullable(),
  pairedAt: z.string(),
  trustedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  /** What this machine's owner lets that one run work in, until when; null when nothing. Absent from a build that does not say. */
  worksHere: z
    .object({
      places: z.array(z.object({ name: z.string().min(1), readOnly: z.boolean() })),
      until: z.string(),
      /** Words gave it more than files: to send or change things outside, or to be sent back what its runs write. */
      actsOutside: z.boolean().optional(),
      returnsFiles: z.boolean().optional(),
    })
    .nullable()
    .optional(),
});
export type PairedMachine = z.infer<typeof pairedMachineSchema>;

/** What this machine's owner lets another run work in, as `worksHere` names it; null when nothing. */
const worksHereSchema = pairedMachineSchema.shape.worksHere.unwrap();

/** Folders one paired machine may be let into with one press, at most. */
export const PEER_PLACES_MAX = 8;

/** `GET /peers/{nodeId}/allowance`: what that machine may do here now, and the projects a person can choose from. */
export const peerAllowanceChoicesSchema = z.object({
  worksHere: worksHereSchema,
  projects: z.array(z.object({ name: z.string().min(1), path: z.string().min(1) })),
});
export type PeerAllowanceChoices = z.infer<typeof peerAllowanceChoicesSchema>;

/**
 * `PUT /peers/{nodeId}/allowance`: all the folders that machine may work in from now on, or, right after it was withdrawn,
 * the same permission once more.
 */
export const peerAllowanceRequestSchema = z.union([
  z.strictObject({ places: z.array(z.strictObject({ path: z.string().min(1).max(4096), readOnly: z.boolean() })).min(1).max(PEER_PLACES_MAX) }),
  z.strictObject({ restore: z.literal(true) }),
]);
export type PeerAllowanceRequest = z.infer<typeof peerAllowanceRequestSchema>;

/**
 * What a press came to. `stopped` is the work of that machine that had not started here and now never will; `going` is what
 * it handed over earlier and still goes on here.
 */
export const peerAllowanceAnswerSchema = z.object({
  worksHere: worksHereSchema,
  stopped: z.number().int().nonnegative(),
  going: z.number().int().nonnegative(),
});
export type PeerAllowanceAnswer = z.infer<typeof peerAllowanceAnswerSchema>;

/** This machine as the other one will see it. `endpoint` is absent when only this computer can reach it. */
export const pairingSelfSchema = z.object({
  nodeId: z.string().min(1),
  label: z.string().min(1),
  fingerprint: z.string().min(1),
  endpoint: z.string().optional(),
});
export type PairingSelf = z.infer<typeof pairingSelfSchema>;

export const pairingListSchema = z.object({ self: pairingSelfSchema, peers: z.array(pairedMachineSchema) });
export type PairingList = z.infer<typeof pairingListSchema>;

/** `POST /peers/invites`: the invitation, and the same thing as the text a person carries over. */
export const pairingInviteAnswerSchema = z.object({ invite: pairInviteSchema, code: z.string().startsWith(PAIRING_CODE_PREFIX) });
export type PairingInviteAnswer = z.infer<typeof pairingInviteAnswerSchema>;

/** `POST /peers/join`: the machine that made the code, recorded here and not yet confirmed. */
export const pairingJoinAnswerSchema = z.object({ self: pairingSelfSchema, peer: pairedMachineSchema });
export type PairingJoinAnswer = z.infer<typeof pairingJoinAnswerSchema>;
