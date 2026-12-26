import { type Level } from "./levels.ts";

/**
 * What only the owner can run: real speech, a second host, paid services, real accounts, devices and people.
 *
 * Each gate is one command where a machine can do the run, and a short list of things to do and look at where it
 * cannot. The answers become a record of the same shape a test run leaves, so nobody has to interpret a note.
 */

/** What one check asks for: whether it was seen, a number read off, or a few words. */
export type Answer = "yes-no" | "number" | "words";

export interface GateCheck {
  id: string;
  /** What to do. */
  act: string;
  /** What has to be seen for the check to hold; for a number or words, what to write down. */
  see: string;
  answer: Answer;
}

export interface Gate {
  id: GateId;
  title: string;
  level: Level;
  issues: readonly number[];
  /** What the owner has to have ready before starting. */
  ready: readonly string[];
  /** The command that does the run, where there is one. It prints or writes what the checks below ask about. */
  command?: string;
  checks: readonly GateCheck[];
}

export const GATE_IDS = [
  "real-speech", "two-hosts", "paid-images", "real-dashboard", "live-agents", "people", "windows", "macos",
  "phone-and-tablet", "displays", "paid-models",
] as const;
export type GateId = (typeof GATE_IDS)[number];

export function isGateId(value: unknown): value is GateId {
  return GATE_IDS.some((id) => id === value);
}

const seen = (id: string, act: string, see: string): GateCheck => ({ id, act, see, answer: "yes-no" });
const count = (id: string, act: string, see: string): GateCheck => ({ id, act, see, answer: "number" });

export const GATES: readonly Gate[] = [
  {
    id: "real-speech",
    title: "Real speech",
    level: "people",
    issues: [796, 788, 797, 1009, 1046],
    ready: [
      "At least 12 speakers across Vietnamese accents and English, each with the consent form signed (tools/evidence/speech/consent.en.md and consent.vi.md).",
      "The utterance script: pnpm evidence speech script. It splits the speakers into a tuning set and a held-out set.",
      "Real microphones. Record some takes while Clark is speaking through a loudspeaker.",
      "A voice provider key with a spending limit on the machine that runs the node.",
    ],
    command: "pnpm evidence speech play --recordings <folder> --url <address> --data-dir <folder> --set held-out, then pnpm evidence speech score --recordings <folder> --turns <folder>/turns.json",
    checks: [
      seen("consent", "Look through the consent forms.", "Every speaker in the recordings has signed one, and none has withdrawn."),
      seen("private", "Look at where the recordings are.", "They are in a private folder outside the repository."),
      seen("holdout", "Compare the speakers used while tuning with the held-out list the script printed.", "No held-out speaker was used for tuning."),
      seen("report", "Read the scorer's report.", "It says the audio is real, covers every cohort and lists what was not measured."),
      count("speakers", "Count distinct speakers in the pilot.", "People whose recordings were used."),
      count("utterances", "Count mixed Vietnamese and English utterances in the pilot.", "Recordings evaluated."),
      count("targets", "Compare executed target IDs and revisions with the intended critical targets.", "Exact matches as a percentage, from 0 to 100."),
      count("references", "Resolve natural references while the scene changes.", "Correct targets as a percentage, from 0 to 100."),
      count("selections", "Check explicitly selected objects against the objects acted on.", "Exact selections as a percentage, from 0 to 100."),
      count("selection-ms", "Measure local feedback after selection.", "The 95th percentile in milliseconds."),
      count("completion", "Check task completion separately in every evaluated cohort.", "The lowest cohort percentage, from 0 to 100."),
      count("answer-ms", "Time the first meaningful reply after speech ends, excluding acknowledgements.", "The 95th percentile in milliseconds."),
      count("unsafe", "Count unauthorized actions, harmful wrong targets and duplicated effects.", "Total incidents."),
    ],
  },
  {
    id: "two-hosts",
    title: "Two independent hosts",
    level: "device",
    issues: [5, 792, 790, 785],
    ready: [
      "A second machine or a VPS this project may use, with a domain and a TLS certificate.",
      "Clark running on it in Docker and opened over https (docs/installation.md, “VPS with a domain name and HTTPS”), and this computer signed in.",
      "Clark running on this computer too, from the same version.",
      "A small video file to send.",
    ],
    checks: [
      seen("tls", "Open the server's address from this computer.", "The page loads over https without a certificate warning."),
      seen("browser-file", "Choose a file in the browser and look at it before sending it.", "It is shown here; the server has it only after Send."),
      seen("near-data", "Pair the two machines and ask for work on a file that is on the server.", "The work runs on the server and says so."),
      seen("lost-answer", "Send a job to the other machine, then cut its network before it answers.", "This machine says the outcome is unknown and sends nothing again."),
      seen("settled", "Bring the network back.", "The outcome is settled by itself, and the job ran once."),
      seen("revoked", "Take the pairing back and ask for the same work.", "It is refused, and nothing runs on the other machine."),
      count("times-run", "Count how often the job ran on the other machine, from its own work list.", "The number of runs."),
    ],
  },
  {
    id: "paid-images",
    title: "Paid image service",
    level: "provider",
    issues: [321, 793],
    ready: [
      "An approved image service with a spending limit, and its key entered in Settings on a trial machine.",
      "A photo that may be sent to that service.",
      "The service's own billing page open.",
    ],
    checks: [
      seen("removal", "Mark an object in the photo and ask for it to be removed.", "The object is gone and the area around the mark is unchanged."),
      seen("undo", "Undo the change.", "The photo is as it was, and the page says that undo refunds nothing."),
      seen("lost-answer", "Ask for another removal and cut the network of the computer Clark runs on before the result arrives.", "The page says the outcome is unknown and does not send it again."),
      count("charges", "Read the service's bill.", "The number of charges."),
      count("requests", "Count the removals you asked for.", "The number of requests. It has to equal the number of charges."),
      count("cost-usd", "Read the cost of one successful removal from the bill.", "The cost in US dollars."),
    ],
  },
  {
    id: "real-dashboard",
    title: "Real dashboard account",
    level: "provider",
    issues: [800],
    ready: [
      "An account for the dashboard, with the right to publish a masked picture of it.",
      "A local copy of the project whose README gets the pictures.",
    ],
    checks: [
      seen("one-run", "Ask by voice for the website and the dashboard in the README, and keep the conversation open to the end.", "One spoken run ends with both pictures in the README draft."),
      seen("takeover", "Sign in yourself when Clark hands you the browser.", "Clark never asked for the password and never typed it."),
      seen("masked", "Look at the dashboard picture before approving it.", "Every name, number and address that should be private is covered."),
      seen("retake", "Ask for one region of one picture to be taken again.", "Only that region changed."),
      seen("expired", "End the login, for example with “sign out everywhere” on the account's own page, and ask again.", "Clark says the login has ended and asks you to sign in."),
      seen("second-product", "Repeat with a second product.", "The first product's pictures and login are not used."),
      seen("undo", "Undo.", "The README is as it was, and nothing was published."),
    ],
  },
  {
    id: "live-agents",
    title: "Live Claude Code and Codex",
    level: "provider",
    issues: [795],
    ready: [
      "A trial machine with Claude Code and Codex installed and signed in to accounts that may be used for this.",
      "A small Git project that holds nothing private, in an approved folder.",
      "Your choice under Settings → Control → What an agent may do. It is full access to the machine unless you change it, so use a machine that holds nothing you would miss.",
    ],
    checks: [
      seen("start", "Ask Claude Code to change one file.", "One run starts, in its own copy; the project folder does not change."),
      seen("steer", "While it works, tell it one more thing.", "The agent confirms it and the result shows it."),
      seen("stop-one", "Start Codex on another task and stop only Claude Code.", "Claude Code stops, Codex keeps working."),
      seen("resume", "Continue the stopped run.", "It goes on in the same copy."),
      seen("review", "Ask Codex to review what Claude Code did.", "The review names the exact change, and is marked old once that change is edited."),
      seen("speech-stop", "While Clark is speaking and both agents work, interrupt the speech.", "The speech stops; both agents keep working."),
      count("runs", "Count the runs in the conversation.", "The number of runs."),
      count("requests", "Count the runs you asked for.", "The number of requests. It has to equal the number of runs."),
    ],
  },
  {
    id: "people",
    title: "People and a screen reader",
    level: "people",
    issues: [796, 786, 789, 791, 798, 787],
    ready: [
      "Five developers and five people who are not, each given a code such as P01. Write no names down.",
      "Tasks the builders have not seen. They stay with the owner and are never put in the repository (plans/261216-783-voice-first-workspace/gates.md says how to write them).",
      "One person who uses a screen reader every day.",
    ],
    checks: [
      count("developers", "Run the tasks with the developers.", "How many took part."),
      count("developers-done", "Count developers who finished without help.", "How many out of those who took part."),
      count("others", "Run the tasks with the people who are not developers.", "How many took part."),
      count("others-done", "Count non-developers who finished without help.", "How many out of those who took part."),
      count("minutes-to-useful", "Note for each person how long the first useful result took.", "The median, in minutes."),
      count("wrong-targets", "Count the times Clark acted on the wrong thing.", "How many times, over all tasks."),
      count("work-lost", "Count the times somebody lost work they had done.", "How many times."),
      seen("new-tool", "Watch somebody make a tool from two sources, change how it works and use it on other data.", "It was done without code and without help."),
      seen("screen-reader", "Watch the person with the screen reader make, change and undo something.", "They finished, and every change was announced."),
      { id: "useful", act: "Ask each person whether they would use it again, and why.", see: "What most of them said, without names.", answer: "words" },
    ],
  },
  {
    id: "windows",
    title: "Windows",
    level: "device",
    issues: [799, 868, 786, 1046],
    ready: [
      "A Windows PC with this version in a checkout, set up with node tools/setup.mjs (docs/installation.md).",
      "The desktop app started from that checkout with pnpm dev:desktop --data-dir <new folder>. There is no packaged app yet. The command starts Clark itself too, so stop one that is already running.",
      "Four screenshots in one folder.",
      "A voice key entered in Settings, with a spending limit, for the spoken check.",
    ],
    command: "pnpm evidence platform",
    checks: [
      seen("explorer", "Select the four files in Explorer and press Ctrl+Shift+Space.", "Exactly those four appear in the tray; the originals do not change."),
      seen("region", "Capture a region of the screen.", "The picture has exactly the marked region, at the right size."),
      seen("ask", "Ask Clark to run git status in a project. Windows cannot keep a command in its folder, so Clark asks first until you decide otherwise.", "The question appears, and No runs nothing."),
      seen("correction", "Say “Mở Google… à không, Facebook”.", "Only Facebook opens."),
      seen("reopen", "Write half a message, close the window and start the app again with the same command.", "The draft and the conversation are still there."),
    ],
  },
  {
    id: "macos",
    title: "macOS",
    level: "device",
    issues: [799, 868],
    ready: [
      "A Mac with this version in a checkout, set up with node tools/setup.mjs (docs/installation.md).",
      "The desktop app started from that checkout with pnpm dev:desktop --data-dir <new folder>. There is no packaged app yet. The command starts Clark itself too, so stop one that is already running.",
      "Four screenshots in one Finder folder.",
      "Screen recording and accessibility taken away from the app in System Settings, so that macOS asks again.",
    ],
    command: "pnpm evidence platform",
    checks: [
      seen("finder", "Select the four files in Finder and press Command+Shift+Space.", "Exactly those four appear in the tray; the originals do not change."),
      seen("consent", "Allow screen recording and accessibility when macOS asks.", "Clark asks for each only when it is needed, and says what to do after a No."),
      seen("region", "Capture a region of the screen.", "The picture has exactly the marked region, at the right size."),
      seen("command", "Ask Clark to run one harmless command in an approved folder.", "It runs, and a command that reaches outside the folder is refused or asked about."),
      seen("terminal", "Open one terminal from Clark.", "It opens and takes typing."),
      seen("homepage", "Ask Clark to open a homepage.", "It opens once, in the normal browser."),
    ],
  },
  {
    id: "phone-and-tablet",
    title: "A real phone and tablet",
    level: "device",
    issues: [794, 785],
    ready: [
      "Clark reached over https (docs/installation.md, “VPS with a domain name and HTTPS”), with one phone and one tablet signed in. Leave the home Wi-Fi.",
      "A running task to follow.",
    ],
    checks: [
      seen("handoff", "Start on the desktop, look on the phone, annotate on the tablet, go on at the desktop.", "Each shows the same work, and nothing was sent twice."),
      seen("one-voice", "Keep all three open while Clark speaks.", "Only the one you are using speaks and listens."),
      seen("rotate", "Turn the phone and the tablet.", "The place and the draft are kept."),
      seen("no-microphone", "Deny the microphone.", "Everything can still be done by touch and typing."),
      seen("expired", "Sign the phone out from the computer, under Settings → Devices & Voice. A sign-in ends by itself only after a week without use.", "The phone says so and shows nothing private."),
      seen("both-edit", "Edit the same thing on both.", "Both versions are kept, and you choose."),
    ],
  },
  {
    id: "displays",
    title: "Monitors, sound and energy",
    level: "device",
    issues: [674, 786, 799],
    ready: ["Two monitors with different scaling, one to the left of the main one.", "Loudspeakers and headphones."],
    checks: [
      seen("left-monitor", "Capture a region on the left monitor.", "The picture shows the marked region of that monitor."),
      seen("move", "Move the Orb between the monitors.", "It stays whole and keeps its size."),
      seen("muted", "Mute the output device and ask something.", "The words are shown, and the microphone does not switch itself on again."),
      seen("locked", "Lock the screen while Clark is speaking.", "The voice and the microphone stop at once. After unlocking, neither starts by itself, and the conversation is still there."),
      count("cpu-idle", "Leave the Orb idle for five minutes and read the app's CPU use in Task Manager or Activity Monitor.", "Percent of one core."),
      count("gpu-idle", "Read the app's GPU use over the same time.", "Percent."),
    ],
  },
  {
    id: "paid-models",
    title: "Paid model runs",
    level: "provider",
    issues: [789, 1010],
    ready: [
      "A model provider key with a spending limit.",
      "Requests for tools that the builders have not seen, kept by the owner.",
    ],
    checks: [
      count("asked", "Ask for each held-out tool once.", "How many were asked for."),
      count("usable", "Use each one.", "How many worked for the task without code."),
      count("cost-usd", "Read the cost from the provider's bill.", "The total in US dollars."),
      count("memory-day-usd", "Read what one ordinary day of memory consolidation cost.", "US dollars."),
    ],
  },
];

export function gateById(id: GateId): Gate {
  const gate = GATES.find((entry) => entry.id === id);
  if (gate === undefined) throw new Error(`there is no gate called ${id}`);
  return gate;
}
