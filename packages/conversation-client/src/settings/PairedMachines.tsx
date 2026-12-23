import { type ReactElement, useCallback, useEffect, useId, useState } from "react";

import type { PairedMachine, PairingList } from "@clarkcant/contracts";

import { GatewayError, type GatewayClient } from "../api.ts";
import { readableInstant } from "../blocks.tsx";
import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import type { MessageKey } from "../i18n/messages.ts";
import { MESSAGES_MACHINES_VI } from "../i18n/messages-machines.ts";
import { SettingsRow } from "./controls/primitives.tsx";

/**
 * The person's other computers, and introducing one to this one.
 *
 * A code carried from one screen to the other only makes the introduction. Both screens then show a fingerprint, and
 * nothing passes between the two until a person has compared them and said so on each. A computer is always called by
 * its name or the address it answers at; the software's own id for it is never a thing to read or type.
 */

export type MachinesReading = { kind: "loading" | "older" | "failed" } | { kind: "known"; list: PairingList };

/** What the last thing the person did came to. */
export interface MachinesOutcome {
  tone: "done" | "failed";
  key: MessageKey;
  name?: string;
}

export interface PairedMachinesViewProps {
  reading: MachinesReading;
  /** The code just made here, shown until another is made or this closes. */
  code: string | undefined;
  busy: boolean;
  outcome: MachinesOutcome | undefined;
  /** `address` is what the person typed, when this computer could not tell how it is reached. */
  onMake: (address: string) => void;
  onCopy: () => void;
  onJoin: (code: string, address: string) => void;
  onConfirm: (machine: PairedMachine) => void;
  onEnd: (machine: PairedMachine) => void;
}

/** While somebody is standing at two screens, the other one's half shows up here without asking for it. */
const WATCH_MS = 3_000;

export function machineName(machine: Pick<PairedMachine, "label" | "endpoint">): string {
  if (machine.label !== null) return machine.label;
  try {
    return new URL(machine.endpoint).host;
  } catch {
    return machine.endpoint;
  }
}

/** A refusal in the person's words, by its code: the node's own sentence is English and written for a program. */
export function refusalKey(cause: unknown): MessageKey {
  const key = `machines.refused.${cause instanceof GatewayError ? cause.code : ""}`;
  return key in MESSAGES_MACHINES_VI ? (key as MessageKey) : "machines.refused.other";
}

export function PairedMachines({ client }: { client: GatewayClient }): ReactElement {
  const t = useT();
  const [reading, setReading] = useState<MachinesReading>({ kind: "loading" });
  const [code, setCode] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<MachinesOutcome | undefined>(undefined);

  const read = useCallback(async (): Promise<void> => {
    try {
      const list = await client.pairedMachines();
      setReading(list === undefined ? { kind: "older" } : { kind: "known", list });
    } catch {
      // A list that was read stays on the screen through one failed read: it is still what this computer last said.
      setReading((before) => (before.kind === "known" ? before : { kind: "failed" }));
    }
  }, [client]);
  useEffect(() => {
    void read();
  }, [read]);

  const watching = code !== undefined || (reading.kind === "known" && reading.list.peers.some((machine) => machine.trustedAt === null && machine.revokedAt === null));
  useEffect(() => {
    if (!watching) return;
    const timer = setInterval(() => void read(), WATCH_MS);
    return () => clearInterval(timer);
  }, [watching, read]);

  const act = async (work: () => Promise<MachinesOutcome | undefined>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setOutcome(undefined);
    try {
      setOutcome(await work());
    } catch (cause) {
      setOutcome({ tone: "failed", key: refusalKey(cause) });
    }
    await read();
    setBusy(false);
  };

  return (
    <section className="cc-panel-section" data-machines={reading.kind}>
      <h3>{t("settings.devices.heading")}</h3>
      <PairedMachinesView
        reading={reading}
        code={code}
        busy={busy}
        outcome={outcome}
        onMake={(address) =>
          void act(async () => {
            if (address.trim() === "" && reading.kind === "known" && reading.list.self.endpoint === undefined) {
              return { tone: "failed", key: "machines.refused.ENDPOINT_NEEDED" };
            }
            setCode(undefined);
            setCode(await client.createPairingCode(address));
            return undefined;
          })
        }
        onCopy={() =>
          void act(async () => {
            try {
              await navigator.clipboard.writeText(code ?? "");
              return { tone: "done", key: "machines.copied" };
            } catch {
              return { tone: "failed", key: "machines.copyFailed" };
            }
          })
        }
        onJoin={(given, address) =>
          void act(async () => {
            const machine = await client.joinWithPairingCode(given, address);
            return { tone: "done", key: "machines.joined", name: machineName(machine) };
          })
        }
        onConfirm={(machine) =>
          void act(async () => {
            await client.trustMachine(machine);
            setCode(undefined);
            return { tone: "done", key: "machines.confirmed", name: machineName(machine) };
          })
        }
        onEnd={(machine) =>
          void act(async () => {
            await client.endPairing(machine);
            return { tone: "done", key: "machines.ended", name: machineName(machine) };
          })
        }
      />
    </section>
  );
}

export function PairedMachinesView({ reading, code, busy, outcome, onMake, onCopy, onJoin, onConfirm, onEnd }: PairedMachinesViewProps): ReactElement {
  const t = useT();
  const locale = useLocale();
  const field = useId();
  const [address, setAddress] = useState("");
  const [given, setGiven] = useState("");
  // A code works once: one that was used has no place in the field. One that was refused stays, to be corrected.
  const used = outcome?.key === "machines.joined";
  useEffect(() => {
    if (used) setGiven("");
  }, [used]);
  if (reading.kind === "loading") return <p className="cc-panel-note">{t("settings.common.loading")}</p>;
  if (reading.kind !== "known") {
    return <p className="cc-panel-note" role={reading.kind === "failed" ? "alert" : undefined}>{t(reading.kind === "older" ? "machines.older" : "machines.failed")}</p>;
  }
  const { self } = reading.list;
  const machines = reading.list.peers.filter((machine) => machine.revokedAt === null);
  return (
    <>
      <p className="cc-panel-note">{t("machines.description")}</p>
      <SettingsRow label={t("machines.this")}><span className="cc-badge">{self.label}</span></SettingsRow>
      <div className="cc-machine-print">
        <span className="cc-panel-note">{t("machines.fingerprint")}</span>
        <code data-machine-print="self">{self.fingerprint}</code>
      </div>

      {machines.length === 0 ? (
        <p className="cc-panel-note" data-machines-none="true">{t("machines.none")}</p>
      ) : (
        <ul className="cc-browser-list">
          {machines.map((machine) => {
            const name = machineName(machine);
            const waiting = machine.trustedAt === null;
            return (
              <li key={machine.nodeId} data-machine={name} data-machine-state={waiting ? "waiting" : "trusted"}>
                <SettingsRow
                  label={name}
                  description={
                    waiting ? fillMessage(t("machines.waiting"), { name }) : fillMessage(t("machines.trusted"), { when: readableInstant(machine.trustedAt ?? machine.pairedAt, locale) })
                  }
                >
                  {waiting && (
                    <button type="button" className="cc-action" data-machine-confirm="true" aria-disabled={busy}
                      aria-label={fillMessage(t("machines.confirmNamed"), { name })} onClick={() => onConfirm(machine)}>
                      {t("machines.confirm")}
                    </button>
                  )}
                  <button type="button" className="cc-action" data-machine-end="true" aria-disabled={busy}
                    aria-label={fillMessage(t(waiting ? "machines.rejectNamed" : "machines.endNamed"), { name })} onClick={() => onEnd(machine)}>
                    {t(waiting ? "machines.reject" : "machines.end")}
                  </button>
                </SettingsRow>
                {waiting && <div className="cc-machine-print"><code data-machine-print="other">{machine.fingerprint}</code></div>}
              </li>
            );
          })}
        </ul>
      )}

      {self.endpoint === undefined && (
        <div className="cc-machine-field">
          <label htmlFor={`${field}-address`}>{t("machines.address")}</label>
          <input
            id={`${field}-address`} type="url" className="cc-field-input" value={address} autoComplete="off" spellCheck={false} maxLength={500}
            placeholder="http://" aria-describedby={`${field}-hint`} data-machine-address="true" onChange={(event) => setAddress(event.target.value)}
          />
          <p id={`${field}-hint`} className="cc-panel-note">{t("machines.addressHint")}</p>
        </div>
      )}
      <div className="cc-panel-row">
        <button type="button" className="cc-action" data-machine-make="true" aria-disabled={busy} onClick={() => onMake(address)}>{t("machines.make")}</button>
      </div>
      {code !== undefined && (
        <div className="cc-machine-field">
          <p className="cc-panel-note">{t("machines.made")}</p>
          <code className="cc-machine-code" aria-label={t("machines.code")} data-machine-code="true">{code}</code>
          <div className="cc-panel-row">
            <button type="button" className="cc-action" data-machine-copy="true" onClick={onCopy}>{t("machines.copy")}</button>
          </div>
        </div>
      )}
      <form
        className="cc-machine-field"
        onSubmit={(event) => {
          event.preventDefault();
          if (given.trim() !== "") onJoin(given, address);
        }}
      >
        <label htmlFor={`${field}-code`}>{t("machines.joinLabel")}</label>
        <div className="cc-panel-row">
          <input
            id={`${field}-code`} type="text" className="cc-field-input" value={given} autoComplete="off" spellCheck={false}
            data-machine-join-code="true" onChange={(event) => setGiven(event.target.value)}
          />
          <button type="submit" className="cc-action" data-machine-join="true" aria-disabled={busy || given.trim() === ""}>{t("machines.join")}</button>
        </div>
      </form>
      <p className="cc-panel-note" role="status" data-machines-outcome={outcome?.tone} data-tone={outcome?.tone === "failed" ? "error" : undefined}>
        {outcome === undefined ? "" : fillMessage(t(outcome.key), { name: outcome.name ?? "" })}
      </p>
    </>
  );
}
