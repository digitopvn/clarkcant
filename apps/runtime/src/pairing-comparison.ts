import { createHash, randomBytes } from "node:crypto";

/**
 * The number two screens show while a person pairs two machines, and what makes it worth comparing.
 *
 * It is made on each side from everything that side sent and received: both identities, both token hashes, both addresses
 * and the code. Somebody between the two who changes any of it, which over `http://` takes nothing but being there, makes
 * the two sides work out different numbers.
 *
 * They can still look for a second change that brings the numbers together again. So the machine that made the code adds a
 * random value, made only after it has written down what it was sent. By then its own number is settled, and the one thing
 * left is to find an answer for the other machine that leads to exactly that number: a search through 20 digits, about 66
 * bits, while the code is still good. Without the random value both ends could be varied beforehand, and half the bits
 * would do. The code is taken once, so there is no second number to aim for.
 */
export interface PairingSide {
  nodeId: string;
  publicKey: string;
  /** Where the other machine is to reach this one, as each of the two was told. */
  endpoint: string;
  /** The hash of the token this side will present. */
  tokenHash: string;
}

const DIGITS = 20;

/**
 * How the id of an invitation says that its maker shows a number. A person carries the code from one screen to the other,
 * so nobody between the two machines can take this out of it as they can the random value out of an answer. It is part of
 * the id because a build from before takes a code with anything more in it for no code at all.
 */
export const COMPARING_INVITE = "invite-number";

export function invitesToCompare(inviteId: string): boolean {
  return inviteId.startsWith(`${COMPARING_INVITE}_`);
}

export function newPairingSalt(): string {
  return randomBytes(16).toString("hex");
}

/** One answer for the value the machine that made the code adds, or nothing when it sent none. */
export function readPairingSalt(value: unknown): string | undefined {
  return typeof value === "string" && /^[0-9a-f]{32}$/u.test(value) ? value : undefined;
}

export function pairingComparison(exchange: { inviteId: string; salt: string; issuer: PairingSide; joiner: PairingSide }): string {
  const side = ({ nodeId, publicKey, endpoint, tokenHash }: PairingSide): string[] => [nodeId, publicKey, endpoint, tokenHash];
  // A list of strings as JSON reads one way only, so no two exchanges are written the same.
  const text = JSON.stringify(["clarkcant pairing comparison 1", exchange.inviteId, exchange.salt, ...side(exchange.issuer), ...side(exchange.joiner)]);
  const number = BigInt(`0x${createHash("sha256").update(text).digest("hex")}`) % 10n ** BigInt(DIGITS);
  return (number.toString().padStart(DIGITS, "0").match(/.{4}/gu) ?? []).join(" ");
}
