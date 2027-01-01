import { type ReactElement, useCallback, useEffect, useId, useState } from "react";

import type { PairedMachine, PairingList, PeerAllowanceAnswer, PeerAllowanceChoices } from "@clarkcant/contracts";

import { GatewayError, type GatewayClient } from "../api.ts";
import { readableInstant } from "../blocks.tsx";
import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import type { MessageKey } from "../i18n/messages.ts";
import { MESSAGES_MACHINES_VI } from "../i18n/messages-machines.ts";
import { canPickFolder, pickFolderOnDesktop } from "../desktop-compact.ts";
import { SettingsRow } from "./controls/primitives.tsx";
import { type MachinePlace, MachineWork } from "./MachineWork.tsx";

/**
 * The person's other computers, and introducing one to this one.
 *
 * A code carried from one screen to the other only makes the introduction. Both screens then show one number, made from all
 * that the two sent each other, and nothing passes between them until a person has seen the same one on both and said so on
 * each. A computer running a version without the number is told apart, and trusted only by a choice of its own. A computer is always called by
 * its name or the address it answers at; the software's own id for it is never a thing to read or type.
 */

export type MachinesReading = { kind: "loading" | "older" | "failed" } | { kind: "known"; list: PairingList };

/** What the last thing the person did came to. */
export interface MachinesOutcome {
  tone: "done" | "failed";
  key: MessageKey;
  name?: string;
  /** The computer the sentence is about while it stays paired: once it is gone, the sentence no longer holds. */
  about?: string;
  /** What became of the work that computer had handed over, when what it may do here changed. */
  work?: Pick<PeerAllowanceAnswer, "stopped" | "going">;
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
  /** The computer whose permission was just taken back here, which one press gives again. */
  withdrawn: string | undefined;
  projectsFor: (machine: PairedMachine) => Promise<PeerAllowanceChoices["projects"]>;
  pickFolder: (() => Promise<string | undefined>) | undefined;
  onAllow: (machine: PairedMachine, places: MachinePlace[]) => Promise<boolean>;
  onAgain: (machine: PairedMachine) => void;
  onWithdraw: (machine: PairedMachine) => void;
}

/** While somebody is standing at two screens, the other one's half shows up here without asking for it. */
const WATCH_MS = 3_000;
/** A settled pairing is read less often: this is how the panel learns the other computer stopped it. */
const SETTLED_WATCH_MS = 5_000;

/** How often the list is read again, or nothing when no other computer can change it. */
export function watchEvery(code: string | undefined, reading: MachinesReading): number | undefined {
  const peers = reading.kind === "known" ? reading.list.peers.filter((machine) => machine.revokedAt === null) : [];
  if (code !== undefined || peers.some((machine) => machine.trustedAt === null)) return WATCH_MS;
  return peers.length > 0 ? SETTLED_WATCH_MS : undefined;
}

export function machineName(machine: Pick<PairedMachine, "label" | "endpoint">): string {
  if (machine.label !== null) return machine.label;
  try {
    return new URL(machine.endpoint).host;
  } catch {
    return machine.endpoint;
  }
}

/** Whether others on the network can read what goes to an address: plain `http://`, and not this computer itself. */
export function isPlainAddress(endpoint: string): boolean {
  try {
    const { protocol, hostname } = new URL(endpoint);
    return protocol === "http:" && !/^(?:localhost|127\.[\d.]+|\[::1\])$/u.test(hostname);
  } catch {
    return false;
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
  const [withdrawn, setWithdrawn] = useState<string | undefined>(undefined);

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

  const every = watchEvery(code, reading);
  useEffect(() => {
    if (every === undefined) return;
    const timer = setInterval(() => void read(), every);
    return () => clearInterval(timer);
  }, [every, read]);

  const act = async (work: () => Promise<MachinesOutcome | undefined>): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setOutcome(undefined);
    let done = true;
    try {
      setOutcome(await work());
    } catch (cause) {
      done = false;
      setOutcome({ tone: "failed", key: refusalKey(cause) });
    }
    await read();
    setBusy(false);
    return done;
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
            return { tone: "done", key: "machines.joined", name: machineName(machine), about: machine.nodeId };
          })
        }
        onConfirm={(machine) =>
          void act(async () => {
            await client.trustMachine(machine);
            setCode(undefined);
            return { tone: "done", key: "machines.confirmed", name: machineName(machine), about: machine.nodeId };
          })
        }
        onEnd={(machine) =>
          void act(async () => {
            await client.endPairing(machine);
            return { tone: "done", key: "machines.ended", name: machineName(machine) };
          })
        }
        withdrawn={withdrawn}
        projectsFor={(machine) => client.projectsForMachine(machine)}
        // A folder chosen in this computer's dialog names one on the computer Clark runs on only when they are the same.
        pickFolder={
          canPickFolder() && client.nodeOnThisMachine()
            ? async () => {
                const picked = await pickFolderOnDesktop(t("machines.placePick"));
                return picked.kind === "picked" ? picked.path : undefined;
              }
            : undefined
        }
        onAllow={(machine, places) =>
          act(async () => {
            const work = await client.allowMachine(machine, { places });
            setWithdrawn(undefined);
            return { tone: "done", key: "machines.allowed", name: machineName(machine), about: machine.nodeId, work };
          })
        }
        onAgain={(machine) =>
          void act(async () => {
            const work = await client.allowMachine(machine, { restore: true });
            setWithdrawn(undefined);
            return { tone: "done", key: "machines.allowed", name: machineName(machine), about: machine.nodeId, work };
          })
        }
        onWithdraw={(machine) =>
          void act(async () => {
            const work = await client.withdrawMachine(machine);
            setWithdrawn(machine.nodeId);
            return { tone: "done", key: "machines.withdrawn", name: machineName(machine), about: machine.nodeId, work };
          })
        }
      />
    </section>
  );
}

export function PairedMachinesView({
  reading, code, busy, outcome, onMake, onCopy, onJoin, onConfirm, onEnd, withdrawn, projectsFor, pickFolder, onAllow, onAgain, onWithdraw,
}: PairedMachinesViewProps): ReactElement {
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
  const plain = (endpoint: string | undefined): ReactElement | null => endpoint === undefined || !isPlainAddress(endpoint) ? null : (
    <p className="cc-panel-note" data-machine-plain="true">{fillMessage(t("machines.plain"), { address: endpoint })}</p>
  );
  // The other computer can end a pairing at any time, and what was said about it goes with it.
  const said = outcome?.about !== undefined && !machines.some((machine) => machine.nodeId === outcome.about) ? undefined : outcome;
  // With an older version on the other side, fingerprints are all there is to look at.
  const byFingerprint = machines.some((machine) => machine.trustedAt === null && machine.comparison === null);
  return (
    <>
      <p className="cc-panel-note">{t("machines.description")}</p>
      <SettingsRow label={t("machines.this")}><span className="cc-badge">{self.label}</span></SettingsRow>
      {plain(self.endpoint)}
      {byFingerprint && (
        <div className="cc-machine-print">
          <span className="cc-panel-note">{t("machines.fingerprint")}</span>
          <code data-machine-print="self">{self.fingerprint}</code>
        </div>
      )}

      {machines.length === 0 ? (
        <p className="cc-panel-note" data-machines-none="true">{t("machines.none")}</p>
      ) : (
        <ul className="cc-browser-list">
          {machines.map((machine) => {
            const name = machineName(machine);
            const waiting = machine.trustedAt === null;
            const uncompared = waiting && machine.comparison === null;
            const words = {
              state: uncompared ? "machines.uncompared" : "machines.waiting",
              trust: uncompared ? "machines.trustUncompared" : "machines.confirm", trustNamed: uncompared ? "machines.trustUncomparedNamed" : "machines.confirmNamed",
              end: uncompared ? "machines.remove" : waiting ? "machines.reject" : "machines.end",
              endNamed: uncompared ? "machines.removeNamed" : waiting ? "machines.rejectNamed" : "machines.endNamed",
            } as const;
            return (
              <li key={machine.nodeId} data-machine={name} data-machine-state={uncompared ? "uncompared" : waiting ? "waiting" : "trusted"}>
                <SettingsRow
                  label={name}
                  description={
                    waiting ? fillMessage(t(words.state), { name }) : fillMessage(t("machines.trusted"), { when: readableInstant(machine.trustedAt ?? machine.pairedAt, locale) })
                  }
                >
                  {waiting && (
                    <button type="button" className="cc-action" data-machine-confirm="true" aria-disabled={busy}
                      aria-label={fillMessage(t(words.trustNamed), { name })} onClick={() => onConfirm(machine)}>
                      {t(words.trust)}
                    </button>
                  )}
                  <button type="button" className="cc-action" data-machine-end="true" aria-disabled={busy}
                    aria-label={fillMessage(t(words.endNamed), { name })} onClick={() => onEnd(machine)}>
                    {t(words.end)}
                  </button>
                </SettingsRow>
                {waiting && (
                  <div className="cc-machine-print">
                    <code data-machine-print={uncompared ? "fingerprint" : "number"}>{machine.comparison ?? machine.fingerprint}</code>
                  </div>
                )}
                {!waiting && machine.worksHere !== undefined && (
                  <p className="cc-panel-note cc-machine-works" data-machine-works={machine.worksHere === null ? "no" : "yes"}>
                    {machine.worksHere === null
                      ? fillMessage(t("machines.worksNot"), { name })
                      : fillMessage(t("machines.works"), {
                          name, until: readableInstant(machine.worksHere.until, locale),
                          places: machine.worksHere.places.map((place) => (place.readOnly ? fillMessage(t("machines.readOnly"), { place: place.name }) : place.name)).join(", "),
                        })}
                  </p>
                )}
                {!waiting && machine.worksHere !== undefined && (
                  <MachineWork
                    name={name} worksHere={machine.worksHere} busy={busy} withdrawn={withdrawn === machine.nodeId} pickFolder={pickFolder}
                    choose={() => projectsFor(machine)} onAllow={(places) => onAllow(machine, places)} onAgain={() => onAgain(machine)} onWithdraw={() => onWithdraw(machine)}
                  />
                )}
                {plain(machine.endpoint)}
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
          {plain(address.trim())}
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
      <p className="cc-panel-note" role="status" data-machines-outcome={said?.tone} data-tone={said?.tone === "failed" ? "error" : undefined}>
        {said === undefined ? "" : [
          fillMessage(t(said.key), { name: said.name ?? "" }),
          ...(said.work === undefined || said.work.stopped === 0 ? [] : [fillMessage(t("machines.workStopped"), { count: said.work.stopped })]),
          ...(said.work === undefined || said.work.going === 0 ? [] : [fillMessage(t("machines.workGoing"), { count: said.work.going })]),
        ].join(" ")}
      </p>
    </>
  );
}
