import { GATES, type GateId, type Gate } from "./gates.ts";
import { LEVELS, type Level } from "./levels.ts";

/**
 * The scenarios of the voice-first workspace, and which test exercises each of them today.
 *
 * To add a spec, add one line to its scenario's `proofs`: the level it proves, the file, and the exact titles in it.
 * A title the spec fills in, such as `stops when ${how}`, is given as the runner prints it.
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
      chromium("apps/web/e2e/orb-quiet.spec.ts",
        "a microphone that is not allowed is said with one next step on the Orb, and typing goes on",
        "without a voice provider the Orb says so, asks for the key there, and typing goes on"),
      fixture("apps/runtime/test/isolation-question.spec.ts",
        "asks nothing when it starts, is opened and answers, and one thing once when the first command needs it"),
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
      chromium("apps/web/e2e/orb-quiet.spec.ts",
        "switching Clark's voice off stops it at once, keeps the captions and the choices, and leaves the microphone alone",
        "a hidden window stops listening, playing and moving, and coming back turns the microphone on for nobody",
        "locking the computer stops the microphone and Clark's voice at once, and unlocking it starts neither"),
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
      fixture("apps/runtime/test/coding-agent-targets.spec.ts",
        "is the only thing asked when the request was spoken, and the answer starts one run on that branch",
        "starts nothing once the branch has moved, the answer is nobody's, or the node has restarted"),
      fixture("apps/runtime/test/coding-agent-named-branch.spec.ts",
        "tells a branch that is asked for from one that is ruled out"),
      chromium("apps/web/e2e/voice-widget-action.spec.ts",
        "a spoken correction changes the period only to the final choice"),
      chromium("apps/web/e2e/coding-agent-name-choice.spec.ts",
        "a name said aloud is shown in both spellings, and the number said aloud starts one run on that one",
        "the keyboard alone chooses between two spellings, and pressing again starts nothing more",
        "a name asked for at the desk is chosen by touch on the phone, and neither a second tap nor a late press at the desk starts more"),
    ],
    openGates: ["real-speech", "live-agents"],
  },
  {
    id: "UX-04",
    title: "Moving target",
    issues: [788],
    proofs: [
      fixture("apps/runtime/test/voice-turn-scene.spec.ts",
        "means what stood there when it began, whatever stands there by the time the words are known",
        "asks once about one that was removed while they spoke, and finishes with the answer"),
      fixture("apps/runtime/test/scene-grounding.spec.ts",
        "asks once about one that is gone, never takes what stands in its place, and finishes with the answer"),
      chromium("apps/web/e2e/canvas-pointing.spec.ts",
        "the one on the left is the one that stood there when the sentence began"),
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
      fixture("apps/runtime/test/coding-agent-stop-choice.spec.ts",
        "asks which one is meant by “Dừng lại” when spoken, and stops only the one chosen",
        "takes the agent's name as the spoken answer, and nothing when that name still fits two"),
      chromium("apps/web/e2e/coding-agent-stop.spec.ts",
        "“Dừng Codex”, said aloud, ends Codex's run alone and Claude Code finishes its own",
        "a stop that names nothing asks which agent, and “stop the second one” said aloud ends the second alone",
        "“Stop the second one” with no list in sight shows one first, and the keyboard alone chooses from it",
        "an unnamed stop is answered with the pointer, and pressing twice stops no second agent"),
      chromium("apps/web/e2e/coding-agent-follow-up.spec.ts",
        "what waits can be stopped before it starts, by pointer, and then never does; the other one goes on, on the canvas too"),
      fixture("apps/runtime/test/coding-agent-words.spec.ts",
        "the screens get the line claude wrote last, and nothing a model reads has it",
        "the screens get the line codex wrote last, and nothing a model reads has it",
        "nothing is shown for one that wrote nothing yet",
        "holds no secret, also not one with an unseen character in it"),
      fixture("packages/storage/test/task-follow-ups.spec.ts",
        "is kept with exactly what was asked, and once however often it is asked",
        "refuses to wait for itself, or for work that waits for it"),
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
      fixture("apps/runtime/test/canvas-contents.spec.ts",
        "names a widget from its own words, says what it shows, and which conversation it came from",
        "tells apart what this version cannot draw, what is gone and what another computer holds"),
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
      chromium("apps/web/e2e/own-tool-on-phone.spec.ts",
        "a tool made up from two lists is changed, kept, and used on a phone with other lists"),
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
      chromium("apps/web/e2e/photo-kinds.spec.ts",
        "a slider held down with a key is one change to take back"),
      chromium("apps/web/e2e/local-photo.spec.ts",
        "everything one sentence asks for is one step, by voice and typed, and the photo that is saved is the one shown",
        "a photo edit asked of Clark is the same edit, on the photo the message took along, with one undo"),
      chromium("apps/web/e2e/canvas-pointing.spec.ts",
        "a whole request goes to Clark, is done in one go, said once, and one undo brings all of it back"),
      fixture("packages/conversation-client/test/typed-photo-edit.spec.ts",
        "opens the one photo, and asks which one when there are more",
        "keeps the person's own words with the command"),
      fixture("packages/conversation-client/test/photo-commands.spec.ts",
        "goes to the photo that was opened last, and only to one"),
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
      chromium("apps/web/e2e/phone-tablet.spec.ts",
        "a note written on the tablet while away joins a change made on the desktop, and two titles are both kept until one is chosen, once"),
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
      chromium("apps/web/e2e/signed-in-browsers.spec.ts",
        "a computer nothing else can open says what a phone would need, and offers no link"),
      fixture("apps/desktop/test/other-homes.spec.ts",
        "has no preload and no Node, keeps its own storage, and says which computer it shows",
        "remembers the address and never the code, and forgetting it erases the sign-in",
        "stays at its address: a link elsewhere is offered to the browser, and only if the person says so",
        "gives the page nothing of this computer, and the microphone only when the person agrees",
        "says when the other computer is lost, and never offers to go on past a bad certificate"),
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
    proofs: [
      chromium("apps/web/e2e/phone-tablet.spec.ts",
        "work given out on the desktop is followed on the phone, noted on the tablet and taken up again as it was left",
        "a running task opened on the phone starts neither microphone nor speech, and taking the talk over is asked for and told",
        "a question the phone does not have in full cannot be approved there, says why, and can be where it is whole"),
      chromium("apps/web/e2e/signed-in-browsers.spec.ts",
        "a phone comes in with the link the owner's Settings show it, and the link is gone once it did"),
    ],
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
      fixture("apps/runtime/test/coding-agent-bring.spec.ts",
        "refuses a revision that is no longer the one that was shown"),
      chromium("apps/web/e2e/coding-agent-follow-up.spec.ts",
        "when the first one fails the person is told why, and one press starts the second one anyway"),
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
        "the live regions are bounded rather than re-reading the conversation"),
      chromium("apps/web/e2e/control-names.spec.ts",
        "every control in the chat, on the canvas, in each settings tab and on the Orb has a name to read out"),
      chromium("apps/web/e2e/canvas.spec.ts",
        "everything is done from the keyboard, without movement and without a microphone"),
      fixture("apps/runtime/test/typed-turn-scene.spec.ts",
        "becomes the same typed action a click would, on the thing that was there",
        "removes, chooses and groups what is called by its name or its kind, and nothing when no single thing has that name"),
      fixture("packages/core/test/canvas-intents.spec.ts",
        "goes to one thing named on it, in the words and spelling the person used",
        "selects by number or by kind, with a range kept a range"),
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
      chromium("apps/web/e2e/orb-readme.spec.ts",
        "four screenshots selected on the desktop and one sentence become a README preview, with the chat closed",
        "four pictures dropped on the Orb in a browser become the same README preview",
        "four pictures pasted on the Orb become the same README preview, and the clipboard is never read",
        "the newest pictures of the approved screenshots folder become the same README preview, with the keyboard alone",
        "a draft that fails after it was queued says so on the Orb, with why and the next step"),
      chromium("apps/web/e2e/orb-tray.spec.ts",
        "what was selected is on the Orb with its count and source, and one press and one sentence send it",
        "taking one out, pinning and clearing come to the same tray by voice, by keyboard and by pointer"),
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
      fixture("apps/runtime/test/voice-turn-scene.spec.ts",
        "joins presses on two things, though the pointer ends over a third and the words come late",
        "asks instead of guessing when a press has no time",
        "asks instead of guessing when a press arrives after one pressed later",
        "never joins a press or a screen that belongs to another window"),
      fixture("apps/runtime/test/coding-agent-pointing.spec.ts",
        "a picture goes along as the one input of one run when it was spoken",
        "belongs to the one message it was said with, and to nothing the person did not choose"),
      chromium("apps/web/e2e/attachments.spec.ts",
        "choosing files while speaking keeps only the corrected picks when the pointer finishes elsewhere"),
      chromium("apps/web/e2e/canvas-pointing.spec.ts",
        "two things pressed while speaking are the two that are meant, wherever the pointer comes to rest"),
      liveVoice("two picks while speaking keep gesture order after the pointer moves away", "CC_LIVE_SCREENSHOTS", "CC_LIVE_PICKS"),
    ],
    openGates: ["real-speech"],
  },
  {
    id: "UX-19",
    title: "Numbered range without hands",
    issues: [798, 787],
    proofs: [
      fixture("apps/runtime/test/lens-turn.spec.ts",
        "refuses a number that is not there or was said twice, and says what there is",
        "never counts a number whose thing is gone, and says so instead of taking the next one"),
      fixture("apps/runtime/test/voice-turn-scene.spec.ts",
        "means the numbers that were up as it began, though others are put up while they speak"),
      chromium("apps/web/e2e/lens.spec.ts",
        "typed: numbers go up, exactly those that were said are chosen, and only what is asked for next is done",
        "a number stays with its thing, goes when that goes, and never comes to mean another",
        "spoken: choosing, refining, going back and putting the numbers away",
        "by keyboard alone, as one list that is read out in order",
        "a picture without parts is divided twice, and the place chosen in it is what the sentence is about",
        "thirty alike keep their numbers when the page is laid out anew, and one sentence does what takes a press for each by hand"),
      chromium("apps/web/e2e/orb-tray.spec.ts",
        "several things go out of the tray in one sentence, spoken or typed, and none when a number is not there"),
    ],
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
      fixture("apps/runtime/test/readme-from-browser.spec.ts",
        "takes, reviews, drafts, previews and undoes them for two unrelated products",
        "waits with its reason and the two ways on, and is never counted as captured"),
      fixture("apps/runtime/test/readme-rerun.spec.ts",
        "adds only the missing image to the one section, and Undo takes back only that one"),
      fixture("apps/runtime/test/browser-node-shots.spec.ts",
        "are masked where they were taken, and only the ones the person kept travel"),
      chromium("packs/browser-playwright/test/protected-document.spec.ts",
        "keeps the account covered across crop, mask, Undo and the final reviewed README image"),
      chromium("apps/web/e2e/journeys/readme-dashboard.spec.ts",
        "four pictures of a site and of a dashboard whose session ends midway stand once in the README, and Undo takes them out"),
      chromium("apps/web/e2e/journeys/readme-one-request.spec.ts",
        "a request in everyday words becomes a README draft after one look at the pictures",
        "two READMEs that fit are asked about once, and the one chosen gets the pictures in its own folder and language"),
      chromium("apps/web/e2e/journeys/readme-one-request.spec.ts",
        "public pages and the signed-in dashboard of one request end in one README draft, in the order the person leaves them"),
      fixture("apps/runtime/test/project-website-scripts.spec.ts",
        "runs the code of a page only after a look without it found nothing",
        "asks for permission again before the second look"),
      chromium("packs/browser-playwright/test/public-scripts.spec.ts",
        "takes a picture of a page only its own code can draw, and none without that code",
        "lets the page's code read its own site and do nothing else"),
      fixture("apps/runtime/test/readme-target.spec.ts",
        "reads a package and a language together",
        "says the same things in both languages, in everyday words"),
      fixture("apps/runtime/test/readme-which-one.spec.ts",
        "changes both in one draft with one copy of each picture, and one Undo restores both",
        "is asked about once with the names when two fit, and a tap on one starts that draft"),
      fixture("packs/project-work/test/readme-draft.spec.ts",
        "writes both READMEs, each in its own language, line endings and place, shows only its own lines, and undoes them exactly"),
      fixture("packs/project-work/test/readme-files.spec.ts",
        "is the one of a part the person names, whatever way they say it",
        "is asked for when two parts have the same name, and never guessed when none has it"),
      fixture("packs/project-work/test/readme-layout.spec.ts",
        "stand side by side at a width a page can hold, and a wide one keeps the whole width"),
      fixture("packs/project-work/test/readme-pictures.spec.ts",
        "follows the README first, then the repository, then docs/images",
        "go where Git includes them, and nowhere when it includes them nowhere"),
      fixture("packs/project-work/test/readme-words.spec.ts",
        "reads the language from the README's own sentences",
        "describes a picture with what its name says, in the README's language, and never more"),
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
      chromium("apps/web/e2e/composition-tables.spec.ts",
        "a survey keeps a place nobody gave off the map, ranks by a rule said in words and lets its table be edited"),
      chromium("apps/web/e2e/saved-tools.spec.ts",
        "tables a person changed are kept as a tool, and opened on another client's rows they can still be changed, totalled and taken back",
        "files that were changed, are too large or come from a newer version import nothing, and a tool with a missing part goes on without it or with another one on a phone"),
    ],
    openGates: ["people", "phone-and-tablet", "paid-models"],
    note: "Three journeys cover it in parts. No one test goes from the idea to using the tool again on a small screen.",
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
      fixture("apps/runtime/test/peer-allowance.spec.ts",
        "is the person's: neither a program carrying their token nor the other machine can press it",
        "with a press stops what had not started, and leaves what runs",
        "with words stops what had not started, and leaves what runs",
        "is never given by a press: not itself, not what holds it, not what is in it, not a link to it"),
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
        "the page of the release before carries on a conversation on this node, and with a sign-in link says it is not connected, not which side is older"),
      chromium("apps/web/e2e/signed-in-browsers.spec.ts",
        "a page and a node that do not speak the same version say which one to bring up to date"),
    ],
    openGates: ["people", "real-speech"],
    note: "The page built from main does not say that it is the older side when a sign-in link is opened in it. A page of this build does.",
  },
];

export const ALL_SCENARIOS: readonly Scenario[] = [...SCENARIOS, ...RELEASE_BOXES];

export function scenarioById(id: string): Scenario | undefined {
  return ALL_SCENARIOS.find((scenario) => scenario.id === id.toUpperCase());
}

/** The journeys that join several scenarios. `pnpm test:release-783` runs them, and one that is skipped fails it. */
export const RELEASE_JOURNEYS = "apps/web/e2e/journeys/";
export const releaseProofs = (): Proof[] =>
  ALL_SCENARIOS.flatMap(({ proofs }) => proofs).filter(({ file }) => file.startsWith(RELEASE_JOURNEYS));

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
