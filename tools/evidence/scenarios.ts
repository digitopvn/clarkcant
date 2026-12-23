import { GATES, type GateId, type Gate } from "./gates.ts";
import { LEVELS, type Level } from "./levels.ts";

/**
 * The scenarios of the voice-first workspace, and which test exercises each of them today.
 *
 * To add a spec, add one line to its scenario's `proofs`: the level it proves, the file, and the exact titles in it.
 * A scenario nobody has written a spec for keeps an empty list. The harness then reports it as "not run", which is
 * what it is.
 *
 * `openGates` is what only the owner can close. A gate leaves the list when a record of it exists and the owner has
 * read it, in the same change that names the record in docs/conformance-traceability.md. Nothing in this directory
 * removes one.
 */
export interface Proof {
  level: Level;
  file: string;
  titles: readonly string[];
  /** Variables the person running it has to set, because the run sends something to a real service. Never set here. */
  optIn?: readonly string[];
  /** The real service it reaches, for a proof at that level. */
  service?: string;
}

export interface Scenario {
  id: string;
  title: string;
  /** The issue that owns it first, then those it also belongs to. */
  issues: readonly [number, ...number[]];
  proofs: readonly Proof[];
  openGates: readonly GateId[];
  /** Said beside the scenario wherever it is listed. */
  note?: string;
}

const fixture = (file: string, ...titles: string[]): Proof => ({ level: "fixture", file, titles });
const chromium = (file: string, ...titles: string[]): Proof => ({ level: "chromium", file, titles });

/** Sends a recording the person chose to the live voice service; docs/voice-live-provider.md says how to make one. */
const liveVoice = (title: string, ...optIn: string[]): Proof => ({
  level: "provider",
  file: "apps/web/e2e/voice-live-provider.spec.ts",
  titles: [title],
  service: "Gemini Live",
  optIn: ["CC_LIVE_PROVIDER_TEST", "CC_LIVE_PROVIDER", "GEMINI_API_KEY", "CC_LIVE_VOICE_WAV", ...optIn],
});

export const SCENARIOS: readonly Scenario[] = [
  {
    id: "UX-01",
    title: "First launch, no microphone or account",
    issues: [786],
    proofs: [
      chromium("apps/web/e2e/orb-local-photos.spec.ts",
        "with no account and microphone permission denied, a dropped photo exports from the welcome Orb",
        "a private region fill and its undo stay with one of two identical drafts through setup"),
      chromium("apps/web/e2e/journeys/first-success.spec.ts",
        "a new profile reaches its first real answer, timed apart from the sample"),
    ],
    openGates: ["people", "windows"],
  },
  {
    id: "UX-02",
    title: "Quiet office",
    issues: [786],
    proofs: [
      chromium("apps/web/e2e/voice.spec.ts",
        "quiet replies keep the microphone and transcript live across an explicit reopen"),
      chromium("apps/web/e2e/desktop-window-controls.spec.ts",
        "native compact and Orb changes preserve one muted voice session and End keeps it closed"),
    ],
    openGates: ["displays"],
  },
  {
    id: "UX-03",
    title: "Vietnamese correction",
    issues: [788],
    proofs: [
      fixture("apps/runtime/test/spoken-symbol-turn.spec.ts",
        "asks about dev after a spoken correction, keeps the source sentence and records just one choice",
        "reads only the case differences, requires a whole number and never sends paths to the reader"),
      chromium("apps/web/e2e/voice-widget-action.spec.ts",
        "a spoken correction changes the period only to the final choice"),
    ],
    openGates: ["real-speech", "live-agents"],
  },
  {
    id: "UX-04",
    title: "Moving target",
    issues: [788],
    proofs: [
      chromium("apps/web/e2e/voice-widget-action.spec.ts",
        "switching overviews mid-sentence skips the action until the person asks again"),
    ],
    openGates: ["real-speech"],
  },
  {
    id: "UX-05",
    title: "Stop while two agents run",
    issues: [795],
    proofs: [
      fixture("apps/runtime/test/spoken-symbol-turn.spec.ts",
        "keeps two Pi edits across voice reconnect and stops only the numbered worker after silencing playback",
        "reaches both live Pi edits through a separate host emergency stop"),
      fixture("apps/runtime/test/coding-agents.spec.ts",
        "gives each its own copy, and stopping one leaves the other working"),
    ],
    openGates: ["real-speech", "live-agents"],
  },
  {
    id: "UX-06",
    title: "Long-running workspace",
    issues: [787],
    proofs: [
      fixture("apps/runtime/test/canvas-controller.spec.ts",
        "finds the photo from before among thirty things, goes back to where the person was, and folds what is idle"),
      chromium("apps/web/e2e/canvas.spec.ts",
        "thirty things later, the photo from before is found by asking, and the view is as it was left",
        "twenty frames, six of which cannot run, come back with no more than eight running"),
    ],
    openGates: [],
    note: "Nothing outside holds it back: it waits for the owner to read a record of the release and decide.",
  },
  {
    id: "UX-07",
    title: "Field survey from scratch",
    issues: [789],
    proofs: [
      chromium("apps/web/e2e/composition-graph.spec.ts",
        "history explores locally and the live map keeps the latest pick without hiding unmapped expenses",
        "the imported survey screenshots, map and costs follow one choice across reload"),
      chromium("apps/web/e2e/composition-tables.spec.ts",
        "a survey keeps a place nobody gave off the map, ranks by a rule said in words and lets its table be edited"),
    ],
    openGates: ["people", "paid-models"],
  },
  {
    id: "UX-08",
    title: "Beyond a template",
    issues: [789],
    proofs: [
      fixture("apps/runtime/test/composition-tables.spec.ts",
        "changes one part and keeps three other edits, the selection and the bindings"),
      chromium("apps/web/e2e/composition-tables.spec.ts",
        "a film's timeline is worked from the keyboard alone: time, cost and the audio that no longer fits follow, and undo survives a reload",
        "what cannot be done here keeps the rest working and offers two ways on, neither of which installs anything"),
    ],
    openGates: ["people", "paid-models"],
  },
  {
    id: "UX-09",
    title: "Reuse a personal tool",
    issues: [791],
    proofs: [
      fixture("apps/runtime/test/saved-tools.spec.ts",
        "proposes the renamed columns, asks where two would do, stops at the other currency, and opens once answered",
        "carries no row, sample, path, id or permission of the first project"),
      chromium("apps/web/e2e/saved-tools.spec.ts",
        "a survey made for one client is opened for another by keyboard, with its columns matched, its currency asked about and nothing of the first client carried over"),
    ],
    openGates: ["people"],
  },
  {
    id: "UX-10",
    title: "Undo only the intended edit",
    issues: [793],
    proofs: [
      fixture("apps/runtime/test/image-edits.spec.ts",
        "never sends again after an answer was lost, until the person does so on purpose",
        "puts an undone adoption back among the waiting results, and nothing else"),
      chromium("apps/web/e2e/photo-service.spec.ts",
        "a spoken edit brightens, a result that arrives late stays its own version, and one request is paid for once"),
    ],
    openGates: ["paid-images"],
  },
  {
    id: "UX-11",
    title: "Two devices edit the same work",
    issues: [785],
    proofs: [
      fixture("apps/runtime/test/workspace-client.spec.ts",
        "merges the note, keeps both titles, and settles them once without repeating anything"),
      chromium("apps/web/e2e/canvas.spec.ts",
        "two edits that met are both kept in words, and the keyboard comes back when the question closes"),
    ],
    openGates: ["phone-and-tablet"],
  },
  {
    id: "UX-12",
    title: "Headless home and browser file",
    issues: [790],
    proofs: [
      chromium("apps/web/e2e/signed-in-browsers.spec.ts",
        "a file on this computer is looked at here, sent only when asked to, and can be called back half way",
        "a path typed in the browser is not looked for on the node"),
    ],
    openGates: ["two-hosts"],
  },
  {
    id: "UX-13",
    title: "GPU node offline",
    issues: [792],
    proofs: [
      fixture("apps/runtime/test/mesh-paid-run.spec.ts",
        "keeps the last it said through a lost acknowledgement and a restart, and neither pays twice nor sends the footage elsewhere"),
      fixture("apps/runtime/test/mesh-reconcile.spec.ts",
        "is told once with the last it said and how old that is, and nothing is sent again or to another machine"),
      fixture("apps/runtime/test/peer-delegation.spec.ts",
        "tells the sender its outcome is unknown when the node running it restarted part-way"),
    ],
    openGates: ["two-hosts", "paid-images"],
  },
  {
    id: "UX-14",
    title: "Phone during a desktop run",
    issues: [794],
    proofs: [],
    openGates: ["phone-and-tablet"],
  },
  {
    id: "UX-15",
    title: "Review after a new commit",
    issues: [795],
    proofs: [
      fixture("apps/runtime/test/coding-agents.spec.ts",
        "reviews exactly the diff it was given, and the review stays with that diff when the work changes",
        "drops a review whose changes were edited while it was being written"),
    ],
    openGates: ["live-agents"],
  },
  {
    id: "UX-16",
    title: "Accessible operation without sight or speech",
    issues: [787],
    proofs: [
      chromium("apps/web/e2e/accessibility.spec.ts",
        "the main journey can be completed with the keyboard alone",
        "the controls a screen reader lands on have names"),
      chromium("apps/web/e2e/canvas.spec.ts",
        "everything is done from the keyboard, without movement and without a microphone"),
    ],
    openGates: ["people"],
  },
  {
    id: "UX-17",
    title: "Four screenshots in Explorer, one utterance",
    issues: [786, 799, 795],
    proofs: [
      fixture("apps/runtime/test/selected-images.spec.ts",
        "returns the exact four original voice selections in display order, despite a later message"),
      fixture("apps/desktop/test/desktop-system.spec.ts",
        "reads the files selected in Explorer, and counts folders and things with no file behind them"),
      chromium("apps/web/e2e/attachments.spec.ts",
        "speaking about four screenshots stores the corrected order once and preserves the draft"),
      chromium("apps/web/e2e/desktop-context.spec.ts",
        "the summon key brings in the selection, and it reaches the message only when it is attached"),
      liveVoice("four spoken image references keep the selected order through storage and reload", "CC_LIVE_SCREENSHOTS"),
    ],
    openGates: ["real-speech", "windows", "macos"],
  },
  {
    id: "UX-18",
    title: "Point at A then B, end over C, late transcript",
    issues: [797, 788],
    proofs: [
      fixture("apps/runtime/test/voice-attachment-picks.spec.ts",
        "rejects a correction older than the previous press even with consecutive sequence numbers"),
      chromium("apps/web/e2e/attachments.spec.ts",
        "choosing files while speaking keeps only the corrected picks when the pointer finishes elsewhere"),
      liveVoice("two picks while speaking keep gesture order after the pointer moves away", "CC_LIVE_SCREENSHOTS", "CC_LIVE_PICKS"),
    ],
    openGates: ["real-speech"],
  },
  {
    id: "UX-19",
    title: "Numbered range without hands",
    issues: [798, 787],
    proofs: [],
    openGates: ["people"],
    note: "Holds back only the optional numbered lens.",
  },
  {
    id: "UX-20",
    title: "Multix website and dashboard to README",
    issues: [800],
    proofs: [
      fixture("apps/runtime/test/readme-images-tool.spec.ts",
        "allows only a person to undo the reviewed draft once after restart, even with concurrent requests"),
      chromium("packs/browser-playwright/test/protected-document.spec.ts",
        "keeps the account covered across crop, mask, Undo and the final reviewed README image"),
    ],
    openGates: ["real-speech", "real-dashboard"],
  },
];

/** The four things the whole workspace has to show before it is released (#783). */
export const RELEASE_BOXES: readonly Scenario[] = [
  {
    id: "BOX-1",
    title: "Code work, a photo and an exact review by voice, one correction, nothing dispatched twice",
    issues: [783, 788, 793, 795],
    proofs: [
      chromium("apps/web/e2e/journeys/release.spec.ts",
        "code work, a photo and a review of the exact change by voice, with one correction and nothing done twice"),
    ],
    openGates: ["real-speech", "live-agents", "paid-images"],
  },
  {
    id: "BOX-2",
    title: "Somebody who does not program invents a tool from two sources, edits, saves and reuses it on a small screen",
    issues: [783, 789, 791, 794],
    proofs: [
      chromium("apps/web/e2e/saved-tools.spec.ts",
        "files that were changed, are too large or come from a newer version import nothing, and a tool with a missing part goes on without it or with another one on a phone"),
    ],
    openGates: ["people", "phone-and-tablet", "paid-models"],
  },
  {
    id: "BOX-3",
    title: "A headless home outlives its client; revoked, stale, offline or unanswered never becomes an action nobody allowed",
    issues: [783, 790, 792],
    proofs: [
      fixture("apps/runtime/test/peer-delegation.spec.ts",
        "answers a hand-over under a grant no longer live with why it does not run",
        "counts a hand-over and its answer once, however often they arrive"),
      fixture("apps/runtime/test/mesh-reconcile.spec.ts",
        "is sent again under the same id and run once"),
      chromium("apps/web/e2e/signed-in-browsers.spec.ts",
        "work asked for in one browser goes on without it, and a second browser carries it on",
        "a browser the owner signs out loses its open answer and everything it could read, and the work stays"),
    ],
    openGates: ["two-hosts"],
  },
  {
    id: "BOX-4",
    title: "Back to chat with everything as it was, and results measured per group of people",
    issues: [783, 796],
    proofs: [
      chromium("apps/web/e2e/canvas.spec.ts",
        "turned off in Settings there is only the chat, which does everything; turned on again the canvas is as it was"),
      chromium("apps/web/e2e/journeys/release.spec.ts",
        "with the workspace turned off, the same requests through chat leave the same history, draft, pin and counts"),
      chromium("apps/web/e2e/journeys/previous-client.spec.ts",
        "the page of the release before carries on a conversation on this node, and says so where it cannot sign in"),
    ],
    openGates: ["people", "real-speech"],
  },
];

export const ALL_SCENARIOS: readonly Scenario[] = [...SCENARIOS, ...RELEASE_BOXES];

export function scenarioById(id: string): Scenario | undefined {
  return ALL_SCENARIOS.find((scenario) => scenario.id === id.toUpperCase());
}

/** The scenarios and release boxes that wait for this gate. */
export function heldBackBy(gate: GateId): Scenario[] {
  return ALL_SCENARIOS.filter((scenario) => scenario.openGates.includes(gate));
}

/**
 * The levels a scenario needs evidence at: always a real browser, what its specs already prove, and the level of every
 * gate still open.
 */
export function levelsNeeded(scenario: Scenario, gates: readonly Gate[] = GATES): Level[] {
  const needed = new Set<Level>(["chromium", ...scenario.proofs.map(({ level }) => level)]);
  for (const gate of gates) if (scenario.openGates.includes(gate.id)) needed.add(gate.level);
  return LEVELS.filter((level) => needed.has(level));
}
