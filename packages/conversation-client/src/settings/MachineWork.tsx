import { type ReactElement, useEffect, useRef, useState } from "react";

import { PEER_PLACES_MAX, type PairedMachine, type PeerAllowanceChoices } from "@clarkcant/contracts";

import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import { SearchSelect } from "../search-select.tsx";
import { SegmentedControl } from "./controls/primitives.tsx";

/**
 * Letting one of the person's other computers run work on this one, and taking that back, beside the sentence that does it.
 *
 * What is given is one folder at a time and says whether files in it may change. Taking it back needs no question first: it
 * is undone with one press for as long as this list is open.
 */

export interface MachinePlace {
  path: string;
  readOnly: boolean;
}

export interface MachineWorkProps {
  name: string;
  worksHere: NonNullable<PairedMachine["worksHere"]> | null;
  busy: boolean;
  /** It was just withdrawn, and can be given again as it was. */
  withdrawn: boolean;
  /** The projects there are to choose from. */
  choose: () => Promise<PeerAllowanceChoices["projects"]>;
  /** The computer's own folder dialog, where this window has one. */
  pickFolder: (() => Promise<string | undefined>) | undefined;
  /** All the folders it may work in from now on. Answers whether it was done. */
  onAllow: (places: MachinePlace[]) => Promise<boolean>;
  onAgain: () => void;
  onWithdraw: () => void;
}

type Projects = { kind: "loading" | "failed" } | { kind: "known"; projects: PeerAllowanceChoices["projects"] };

export function MachineWork(props: MachineWorkProps): ReactElement {
  const { name, worksHere, busy, withdrawn, onAgain, onWithdraw } = props;
  const t = useT();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const named = (key: "machines.allowNamed" | "machines.allowMoreNamed" | "machines.withdrawNamed" | "machines.againNamed"): string => fillMessage(t(key), { name });
  if (open) {
    return (
      <AllowForm
        {...props}
        onClose={() => {
          setOpen(false);
          // The button that opened the form is drawn again in its place.
          requestAnimationFrame(() => opener.current?.focus());
        }}
      />
    );
  }
  return (
    <div className="cc-panel-row">
      {(worksHere === null || worksHere.places.length < PEER_PLACES_MAX) && (
        <button ref={opener} type="button" className="cc-action" data-machine-allow="true" aria-disabled={busy}
          aria-label={named(worksHere === null ? "machines.allowNamed" : "machines.allowMoreNamed")} onClick={() => setOpen(true)}>
          {t(worksHere === null ? "machines.allow" : "machines.allowMore")}
        </button>
      )}
      {worksHere !== null && (
        <button type="button" className="cc-action" data-machine-withdraw="true" aria-disabled={busy} aria-label={named("machines.withdrawNamed")} onClick={onWithdraw}>
          {t("machines.withdraw")}
        </button>
      )}
      {worksHere === null && withdrawn && (
        <button type="button" className="cc-action" data-machine-again="true" aria-disabled={busy} aria-label={named("machines.againNamed")} onClick={onAgain}>
          {t("machines.again")}
        </button>
      )}
    </div>
  );
}

function AllowForm({ name, worksHere, busy, choose, pickFolder, onAllow, onClose }: MachineWorkProps & { onClose: () => void }): ReactElement {
  const t = useT();
  const form = useRef<HTMLFormElement>(null);
  const [projects, setProjects] = useState<Projects>({ kind: "loading" });
  const [path, setPath] = useState("");
  const [readOnly, setReadOnly] = useState(true);
  const read = useRef(choose);
  useEffect(() => {
    let current = true;
    form.current?.focus();
    read.current().then(
      (found) => {
        if (current) setProjects({ kind: "known", projects: found });
      },
      () => {
        if (current) setProjects({ kind: "failed" });
      },
    );
    return () => {
      current = false;
    };
  }, []);
  const known = projects.kind === "known" ? projects.projects : [];
  const project = known.find((one) => one.path === path);
  const earlier = (worksHere?.places ?? []).map((place) => ({ path: place.name, readOnly: place.readOnly }));

  return (
    <form
      ref={form}
      tabIndex={-1}
      className="cc-machine-allow"
      data-machine-allow-form="true"
      aria-label={fillMessage(t("machines.allowNamed"), { name })}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        // The first Escape closes the open list, the next one the form.
        if (event.target instanceof HTMLElement && event.target.getAttribute("aria-expanded") === "true") return;
        event.preventDefault();
        onClose();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (path === "" || busy) return;
        void onAllow([...earlier.filter((place) => place.path !== path), { path, readOnly }]).then((done) => {
          if (done) onClose();
        });
      }}
    >
      {projects.kind === "loading" ? <p className="cc-panel-note" role="status">{t("settings.common.loading")}</p> : null}
      {projects.kind === "failed" ? <p className="cc-panel-note" role="alert">{t("machines.placesFailed")}</p> : null}
      {projects.kind === "known" && known.length === 0 ? (
        <p className="cc-panel-note" data-machine-no-projects="true">{t(pickFolder === undefined ? "machines.placesNone" : "machines.placesNonePick")}</p>
      ) : null}
      {known.length > 0 ? (
        <label>
          {t("machines.place")}
          <SearchSelect
            name="machine-place"
            placeholder={t("machines.placeChoose")}
            value={path}
            {...(project === undefined ? {} : { valueLabel: project.name })}
            options={known.map((one) => ({ value: one.path, label: one.name, note: one.path }))}
            onChange={setPath}
          />
        </label>
      ) : null}
      {pickFolder !== undefined && (
        <div className="cc-panel-row">
          <button type="button" className="cc-action" data-machine-pick="true"
            onClick={() => {
              void pickFolder().then((folder) => {
                if (folder !== undefined) setPath(folder);
              });
            }}>
            {t("machines.placePick")}
          </button>
        </div>
      )}
      {/* Where it is, which tells two projects of one name apart. */}
      {path === "" ? null : <p className="cc-panel-note cc-machine-works" data-machine-place="true">{path}</p>}
      <SegmentedControl
        name="machine-access"
        label={t("machines.access")}
        value={readOnly ? "read" : "write"}
        options={[
          { value: "read", label: t("machines.accessRead"), note: t("machines.accessReadNote") },
          { value: "write", label: t("machines.accessWrite"), note: t(worksHere?.actsOutside === true ? "machines.accessWriteNoteOutside" : "machines.accessWriteNote") },
        ]}
        onChange={(access) => setReadOnly(access === "read")}
      />
      {worksHere?.actsOutside === true && <p className="cc-panel-note" data-machine-acts-outside="true">{t("machines.actsOutside")}</p>}
      {worksHere?.returnsFiles === true && <p className="cc-panel-note" data-machine-returns-files="true">{t("machines.returnsFiles")}</p>}
      <div className="cc-panel-row">
        <button type="submit" className="cc-action" data-machine-allow-submit="true" aria-disabled={busy || path === ""}>{t("machines.allowDo")}</button>
        <button type="button" className="cc-action" data-machine-allow-cancel="true" onClick={onClose}>{t("machines.allowCancel")}</button>
      </div>
    </form>
  );
}
