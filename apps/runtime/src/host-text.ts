import { type AppIntentConfirmationFailure, type AppIntentLocale, type CompositionOperation, type EffectCategory, nowInstant, type WebsiteEditOutcome, type WebsiteShotEdit } from "@clarkcant/contracts";
import type { ConfinementGap } from "@clarkcant/execution-supervisor";
import type { Database, DataFolderProblem, EndedRunStatus } from "@clarkcant/storage";

import { preferredAppIntentLocale } from "./app-intents.ts";
import { UPDATE_WITHOUT_BACKUP } from "./data-commands.ts";
import { KEPT_BECAUSE, type KeptBecause, type PeerAnswer } from "./peer-answers.ts";
import type { ReadmeDraftFailure } from "./readme-draft-failure.ts";
import type { FramePress } from "./application/widget-frame-calls.ts";

/** What kept a channel reply from being sent, so the sentence names the cause and the fix that matches it. */
export type ChannelNotSentCause =
  | { kind: "connection-gone" }
  | { kind: "revoked" }
  | { kind: "no-adapter" }
  | { kind: "policy" }
  | { kind: "provider" }
  | { kind: "ledger" };

/** Why a channel copy of a run's result did not certainly reach the channel. */
export type DeliveryProblem = "not-sent" | "policy" | "unknown" | "unknown-unrecorded" | "stale" | "rate";

/** Where a signal came from, in the parts a sentence names. */
export type SignalOrigin =
  | { from: "github"; family: string; id: string | undefined; repository: string | undefined }
  | { from: "webhook"; source: string }
  | { from: "other" };

/**
 * The words this node writes into a conversation itself, in the person's interface language.
 *
 * Host-written means composed by the node from its own records: a receipt, a report on background work, the labels of
 * a composed surface. The client cannot translate any of it, because it arrives as content rather than as catalog keys,
 * so the language is chosen here, when it is written, from the same `experience.language` preference the intent
 * read-backs use. Vietnamese is the default for a caller that names no language, as it is for `describeAppIntent`.
 *
 * What the model is told (prompts, notes for a turn, tool results) is not here: that is the model's input, not text a
 * person reads.
 */
export interface HostText {
  /** Pictures the public capture may not take. */
  captures: {
    /** Why a private page waits and how it is added. `handback`: a terminal beside this node can review it too. */
    protectedShot: (handback: boolean) => string;
    /** What came of swapping, leaving out or restoring a picture by voice. `count` is how many there were. */
    shotEdits: {
      clarify: string; unmatched: string; unconfirmed: string;
      outcome: (edit: WebsiteShotEdit, outcome: WebsiteEditOutcome, count: number) => string;
    };
  };
  /** The labels and sentences of a composed surface over this node's own records. */
  miniApp: {
    metrics: Record<"completed" | "pending" | "failed" | "created", { label: string; hint: string }>;
    outcomes: { completed: string; failed: string; cancelled: string };
    definitions: { completedAt: string; pending: string };
    /** The text of the regions a template fixes, by slot. */
    fixed: { metricsTitle: string; imageTitle: string; ctaLabel: string; ctaDescription: string };
    slotTitle: { trend: string; table: string; other: string };
    describeMetrics: (summary: string) => string;
    describeTrend: (total: number) => string;
    describeSavedRows: (title: string, rows: number) => string;
    describeCalendar: (events: number) => string;
    describeImage: (alt: string) => string;
    templateTitle: { overview: string; focused: string; agenda: string };
    templateSummary: (title: string, completed: number, pending: number) => string;
    agendaSummary: (events: number) => string;
    layoutTitle: string;
    bindings: { periodChange: string; dateSelect: string; viewSave: string; stateEvent: string; chartView: string; documentPage: string; data: Record<CompositionOperation, string> };
  };
  /** Background work: what the conversation and the inbox are told as one runs, ends or is refused. */
  background: {
    noModel: string;
    dequeued: (title: string) => string;
    doneNotice: (title: string) => string;
    stoppedNotice: (title: string) => string;
    failedNotice: (title: string) => string;
    stoppedReply: (title: string) => string;
    failedReply: (reason: string) => string;
    failed: string;
    deadline: (limit: string) => string;
    closing: string;
    queueFull: (running: number, queued: number) => string;
    alsoRunning: (refusal: string, running: string) => string;
    retrying: (title: string) => string;
    retryMissing: string;
    retryNotRetryable: string;
    retryAlreadyDone: string;
    retryConversationGone: string;
    rebootRerun: (title: string, queued: boolean) => string;
    rebootLost: (title: string, queued: boolean) => string;
    rebootContinue: (title: string, queued: boolean) => string;
  };
  /** A duration as the conversation says it: seconds under a minute, so a short limit never reads "0 minutes". */
  duration: (ms: number) => string;
  /** Receipts for decisions and for tasks. */
  tasks: {
    gitTitle: string;
    patchReviewTitle: string;
    patchReviewSummary: string;
    patchReviewFailed: string;
    gitSummary: string;
    /** `agent`: the coding agent whose run it was. Without one it was Clark's own. */
    gitWorkerUsage: (tokens?: number, estimatedCostUsd?: number, agent?: string) => string;
    draftTitle: string;
    draftFiles: string;
    draftUndone: string;
    undoDraftGoal: (name: string, count: number) => string;
    draftSummary: (count: number) => string;
    draftKept: (count: number) => string;
    /** Why no draft was made, and what to do next. */
    draftFailed: Record<ReadmeDraftFailure, { why: string; next: string }>;
    /** What to do next when the reason has words of its own. */
    draftAgain: string;
    draftNotMade: (why: string, next: string) => string;
    refusedTilePolicy: string;
    refusedPackageInstructions: string;
    refusedCapability: string;
    refusedCommand: string;
    /** `markers` is the project's markers already joined, or empty. */
    projectSessionOpened: (project: string, relPath: string, kind: string, markers: string) => string;
    /** `about` is the task as it is said: its id, or the work's own words for work on another machine. */
    stopped: (about: string) => string;
    stopRequested: (about: string) => string;
    workNotFound: string;
    workAmbiguous: string;
    workStopFailed: string;
    approvalExpired: string;
    /** The work a task was waiting to be allowed to do changed while it waited. */
    approvalOutdated: string;
    approvalDenied: string;
    approvalRerunning: string;
    /** Approved, and started once the task that uses the same executor has ended. */
    approvalWaitsItsTurn: string;
    approvalNotRerun: string;
    settled: (outcome: "succeeded" | "failed" | "cancelled" | "uncertain", about: string, message: string) => string;
    waitingApproval: (about: string, message: string) => string;
    /** `work` is the task's own words, quoted. Another task has what it needs, so it waits; and later, that it started. */
    waitingTurn: (work: string) => string;
    turnCame: (work: string) => string;
    worktreeKept: (work: string, places: readonly { path: string; branch: string }[]) => string;
    retainedCheckout: (work: string, path: string, branch: string) => string;
    /** A README another machine, or a task of a worker here, put pictures in: what it is, and what it does not have. */
    readmeDraftOnly: (branch: string) => string;
    worktreeKeptNoticeTitle: string;
    worktreeKeptNoticeBody: (work: string) => string;
    /** `work` is the task's own words, quoted. */
    capabilityReady: (work: string) => string;
    /** Requests that had waited more than a day when something could run them; `work` quotes the first. */
    skippedWaiting: (count: number, work: string) => string;
    skippedWaitingTitle: string;
    effectRecorded: (work: string, quoted: string, landed: boolean, remaining: number, runGoing: boolean) => string;
    commandInterrupted: (title: string, reaped: boolean) => string;
    taskInterrupted: (goal: string) => string;
  };
  /** Automations: what the conversation and the inbox are told when one fires, waits or is refused. */
  automation: {
    anySignal: string;
    timer: string;
    /** A signal as something that happened, without the program's own names for it. */
    signal: (origin: SignalOrigin) => string;
    refused: (summary: string, because: string, refusal: string) => string;
    refusedTitle: string;
    notStartedTitle: string;
    /** A run that came due while an emergency stop was holding new work back. */
    heldByStop: (summary: string, because: string) => string;
    heldByStopTitle: string;
    /** Parked runs of one routine closed without being run, once something could run them. */
    skipped: (summary: string, count: number) => string;
    skippedTitle: string;
    /** The error itself goes to the node's log and the run's record, never into this sentence. */
    notStarted: (summary: string | undefined, because: string) => string;
    remind: (summary: string, message: string) => string;
    parked: (summary: string, because: string, reason: string) => string;
    parkedTitle: string;
    /** Why a run waits: nothing here can run the capability it needs yet. */
    waitingForCapability: string;
    widened: (what: string) => string;
    scheduledWait: Record<import("./scheduled-project.ts").ScheduledWait, string>;
    /** Why a run is refused: the folder it would work in cannot be checked, or is a clone of another repository. */
    noOriginRemote: (path: string, repository: string) => string;
    wrongClone: (path: string, where: string, expected: string) => string;
    notGitHubRemote: string;
    /** Why a run for another node is refused: no live grant lets that node run it. */
    noLiveGrant: (machine: string) => string;
    /** A run on this machine that will ask for approval before anything happens. */
    startedAsking: (summary: string, because: string) => string;
    /** Once that approval is no longer pending. */
    approvalAnswered: (summary: string, answer: "granted" | "denied" | "expired" | "none") => string;
    /** `peer` names the machine its work runs on, when that is not this one. */
    started: (summary: string, because: string, peer?: string) => string;
    deadSignalTitle: string;
    deadSignal: (what: string) => string;
  };
  /**
   * The label a tool call's row shows, by the tool's name. `label` is the label the tool was defined with, which is
   * Vietnamese and is what a tool this catalog does not name keeps.
   */
  toolLabel: (name: string, label: string) => string;
  /**
   * The rows that record what became of a question: answered, skipped, asked again, or expired. The `…Result` words are
   * what such a row shows when opened; no model reads them. An answered row's result is the note the model is given, so
   * it is not here.
   */
  questions: {
    answered: (prompt: string) => string;
    skipped: (prompt: string) => string;
    skippedResult: string;
    askedAgain: (prompt: string) => string;
    askedAgainResult: string;
    expired: string;
    expiredResult: string;
  };
  /**
   * Work handed to a peer or by one, as this node's owner is told about it. `peer` is that machine's name and `work` the
   * work's own words, quoted: no id of either is said. A peer's own words arrive already quoted.
   */
  delegation: {
    /** What a paired machine is called that never gave itself a name, when not even where it answers is known. */
    unnamedMachine: string;
    waitingApproval: (work: string, peer: string, why: string) => string;
    waitingApprovalTitle: string;
    waitingCapability: (work: string, peer: string) => string;
    waitingCapabilityTitle: string;
    approvedThere: (work: string, peer: string) => string;
    capabilityReadyThere: (work: string, peer: string) => string;
    ranThere: (peer: string, message: string) => string;
    notRunThere: (peer: string, message: string) => string;
    /** The reasons a peer gives in a fixed sentence (`PEER_ANSWERS`), said after which machine it was. */
    peerAnswers: Record<PeerAnswer, string>;
    peerNotReady: string;
    /** The owner there set how many times this machine may run work, and that is used up. */
    peerRunsUsedUp: (runs: number) => string;
    /** Which files a run there wrote and did not send back, each with why, and that its owner lets none be sent. */
    keptThere: (files: string) => string;
    keptBecause: KeptBecause;
    filesStayThere: string;
    refusedByPeer: (peer: string) => string;
    neverSent: (peer: string) => string;
    undeliveredHandOver: (peer: string) => string;
    undeliveredStop: (peer: string) => string;
    resultLost: (peer: string) => string;
    pairingEnded: (peer: string) => string;
    handOverNoticeTitle: string;
    notAllowed: (peer: string, summary: string) => string;
    outsideAllowance: (peer: string, summary: string, path: string) => string;
    /** A folder that is, or holds, Clark's own data was to be given to another machine, which is never done. */
    holdsClarkData: (path: string) => string;
    handedOverWaiting: (peer: string, summary: string) => string;
    handedOverRunning: (peer: string, summary: string) => string;
  };
  /** The files a peer brings back for a task handed to it. */
  files: {
    /** `parts` is what became of each file, already joined. */
    summary: (parts: string) => string;
    notOffered: (name: string) => string;
    received: (name: string) => string;
    downloading: (name: string) => string;
    notTaken: (name: string) => string;
    notReceived: (name: string) => string;
    receivedLater: (name: string, peer: string, work: string) => string;
    failedLater: (name: string, peer: string, work: string) => string;
    /** The evidence a received file leaves on its task: its size, the machine it came from, and that it is the one offered. */
    receivedEvidence: (name: string, bytes: number, peer: string) => string;
  };
  /**
   * What a file search answers and what its approval card asks. A search stays inside the folders this node may work in;
   * the card is for one search of the whole computer.
   */
  fileSearch: {
    needsQuery: string;
    found: (count: number, query: string) => string;
    nothing: (query: string, scanned: string) => string;
    scanned: (files: number, folders: number) => string;
    stoppedBy: Record<"results" | "files" | "budget" | "limit", string>;
    /** Stopped with nothing found, and stopped with more to find; `why` is one of `stoppedBy`. */
    stoppedEarly: (why: string) => string;
    stoppedWithMore: (why: string) => string;
    line: (number: number) => string;
    /** In place of a line that holds a secret. */
    lineWithheld: string;
    /** Said when an ordinary search finds nothing, so a thin answer is not read as an empty computer. */
    stayedInside: string;
    noFolders: string;
    machineCard: (query: string, namesOnly: boolean) => string;
    machineRan: (count: number, query: string) => string;
    machineDenied: string;
    machineRefusedByPolicy: string;
    /** The sentence the conversation carries on from once the search has run. */
    machineContinues: string;
    queryTooLong: (most: number) => string;
  };
  /**
   * What an approval asks about and the row it leaves once it ran: the card's description of the operation, the reason
   * a parked task gives, and the label of the receipt an approved command or capability call writes.
   */
  approvals: {
    credential: {
      saved: (names: string) => string;
      expired: (names: string) => string;
    };
    /** An effect category as a person reads it, for a capability that has no summary of its own. */
    effectCategory: Record<EffectCategory, string>;
    /** What a task needs approval for when its capability says nothing more than its effect category. */
    categoryEffect: (category: EffectCategory) => string;
    /** Why a task is parked until someone approves `effect`. */
    needsApproval: (effect: string) => string;
    /** A browser task's approval: the sites, as hosts, and the request. */
    browserTask: (hosts: string, request: string) => string;
    /** A package capability call the card asks about. */
    capabilityCall: (summary: string, ref: string) => string;
    /** The same, asked by a widget's own frame: which widget, and what press inside it stood behind the call. */
    widgetCapabilityCall: (summary: string, ref: string, widget: { name: string; packageId?: string }, press: FramePress) => string;
    /** A command the card asks about; the folder's provenance and the model's reason follow it. */
    commandCard: (cwd: string) => string;
    /** The same, for a command whose folder is made first. */
    commandCardNewFolder: (cwd: string) => string;
    /** The secret a command is given, by name, on the card that asks to run it. */
    commandSecret: (name: string, variable: string) => string;
    /** The receipt for an approval that was used and ran nothing; `code` says which check stopped it. */
    approvedNotRun: (code: string) => string;
    /** The receipt for an approval whose operation broke off part-way, so its result is not known. */
    approvedUnfinished: string;
    /**
     * How far a command reaches beyond its project, said on the card that asks for it: what it covers, that it is this one
     * command, and that it ends with it. Follows the card's first sentence.
     */
    commandReach: {
      alsoRead: (folders: readonly string[]) => string;
      wholeMachine: string;
      /** This machine cannot keep the command inside its project; `why` is one of `isolationGap`. */
      unisolated: (why: string) => string;
    };
    /** A site opened in the browser of the computer Clark runs on. `computer` is that computer's name. */
    homepage: {
      card: (address: string, computer: string) => string;
      /** Only the hand-off is claimed: nothing here can see whether the page loaded. */
      handed: (address: string, computer: string) => string;
      noBrowser: (address: string, computer: string) => string;
      /** The person is at a browser on another machine. */
      elsewhere: (address: string, computer: string) => string;
      failed: (address: string, computer: string) => string;
      refusedByPolicy: (address: string) => string;
      denied: string;
    };
    /** Why this machine cannot isolate a command, as a clause. */
    isolationGap: Record<ConfinementGap, string>;
    /** What a background task asks before its first command on a machine that cannot isolate one. `why` as above. */
    isolationTask: (input: { goal: string; command: string; cwd: string; why: string }) => string;
    /** Why that task is parked, in its own conversation. */
    isolationTaskParked: string;
    /** The model's answer when the person is already being asked about it in this conversation. */
    isolationAlreadyAsked: string;
    /** The line left where the person answered it for good. */
    isolationRemembered: string;
    /** The line left where the person asked for an answer to be remembered. */
    permissionRemembered: (scope: "session" | "standing") => string;
    /** The receipt on a publication card; what came of it is written under it. */
    publicationDecided: string;
    /** A command's stderr when isolation worked for this node and then did not for this command. */
    isolationFailed: string;
    /** Names a file a command left in its private home folder, which goes with the command; the name follows. */
    strayHomeFile: string;
    /** The first line of a terminal Clark opened, which is held to one project. */
    terminalScope: (project: string) => string;
    /** The row a command leaves when nothing more specific was said about it. */
    commandRan: (cwd: string) => string;
    /** The row an approved capability call leaves. `name` is what the package calls it, when it is known. */
    capabilityRan: (outcome: "job" | "done" | "failed", name: string | undefined) => string;
    /** A command's receipt: the code it exited with (`null` when there was none) and how long it took, already worded. */
    exitEvidence: (exitCode: number | null, took: string) => string;
    /** A command's receipt when it ran out of time. */
    timedOutEvidence: (took: string) => string;
    /** Where the folder a command runs in came from: the words it was found from and its path inside them. */
    foundFrom: (where: string, relPath: string) => string;
    /** A finished command's verdict, for the audit trail and the agent: how it ended, its exit code and how long it took. */
    commandVerdict: (command: string, ended: "stopped" | "timed-out" | "exited", exitCode: number | null, durationMs: number) => string;
    /** A package install the card asks about; the risk tier is the lane's own identifier. */
    installCard: (name: string, version: string, riskTier: string) => string;
    /** Turning on the parts of an installed version that its install left out; `parts` are their kinds. */
    turnOnPartsCard: (name: string, version: string, parts: string, riskTier: string) => string;
    /** A widget dev session asking to run the package being developed, updating as its files change within this reach. */
    devSessionCard: (name: string, version: string, riskTier: string) => string;
    /**
     * Said in the conversation when a widget dev session's new build reaches more than the one before it and the
     * execution policy ran it without asking: what it added, so a wider reach is never taken in silence.
     */
    devSessionWidened: (name: string, generation: number, added: string) => string;
    /** Why Clark may not watch a folder for a widget dev session, and what the person can do instead. */
    devSessionRootNotOwned: (root: string, workspace: string) => string;
    /** Why a widget dev session's build is not running: the person declined it in the inbox. */
    devBuildDenied: string;
    /** Why a widget dev session's build is not running: nobody answered the question about it in time. */
    devBuildExpired: string;
    /** Why a widget dev session's build is not running: the install was recorded, yet another generation runs. */
    devBuildNotActive: string;
    /** A capability grant an install asks about separately. */
    grantCard: (ref: string, name: string, version: string) => string;
    /** A command's result when it printed nothing: a fact worth stating rather than an empty block. */
    noOutput: string;
    /** What ends output cut at its budget, so a cut does not read as a command that printed nothing more. */
    truncated: string;
    /** A command's stderr when it was not run because the node is stopping. */
    refusedWhileStopping: string;
    /** A command's stderr when it could not be started; `cause` is the system's own message. */
    didNotStart: (cause: string) => string;
    /** The map tile policy as the card and its row describe it, and the receipt once it is written. */
    mapTiles: MapTileWords;
    /** Turning a package's instructions on or off in one project, as the card and the receipt say it. */
    packageInstructions: PackageInstructionWords;
  };
  /**
   * The start screen's suggestions. `label` is the chip, `text` what pressing it sends, `source` the line under it.
   * `recency` is how long ago, in words computed from the instant.
   */
  /** The reply to typed words that ask to pin what was last shown. */
  pinWords: { pinned: string; already: string; full: string };
  suggestions: {
    recency: { unknown: string; today: string; yesterday: string; thisWeek: string; earlier: string };
    /** What a "continue this" offer puts in front of the task's goal. */
    continuePrefix: string;
    unfinishedSource: (recency: string) => string;
    pinnedLabel: string;
    pinnedText: string;
    pinnedSource: (recency: string) => string;
    latestLabel: string;
    latestText: string;
    latestSource: string;
    memoryLabel: (text: string) => string;
    memoryText: (text: string) => string;
    memorySource: (recency: string) => string;
    projectLabel: (name: string) => string;
    projectText: (name: string) => string;
    projectSource: string;
  };
  /**
   * The answer to a spoken or typed request that needed confirming: why a confirmation could not be used, and what is
   * said when the person declines. An expired one and a wrong one lead to different next steps, so each is spelled out.
   */
  confirmations: {
    failed: Record<AppIntentConfirmationFailure, string>;
    declined: string;
  };
  /** What the node says on its way out when it cannot start. */
  startup: {
    /** The data was written by a newer version, named by the database versions each side knows. */
    dataIsNewer: (input: { dataDir: string; found: number; supported: number }) => string;
    /** The data is being copied, because the version before cannot open what this update makes of it. */
    copying: (dataDir: string) => string;
    copied: (input: { folder: string; back: string }) => string;
    /** There is no such copy, so the start stopped before the update. */
    notCopied: (problem: DataFolderProblem) => string;
    /** A restore had been cut off, and this start finished it. */
    restoreFinished: (input: { dataDir: string; before: string | undefined }) => string;
    /** It could not be finished, so the start stopped rather than begin on part of the data. */
    restoreUnfinished: (input: { dataDir: string; busy: boolean; detail: string; missing?: string; list: string }) => string;
    /** The copy failed after its work, and the process is the container's own, which is started again the moment it ends. */
    waitingBeforeRetry: (minutes: number) => string;
  };
  /** A standing request's run, told to a channel its envelope names, and what is said here when that fails. */
  delivery: {
    message: (status: EndedRunStatus, summary: string) => string;
    /** The card for a send the policy asks about. The exact words are shown under it. */
    approval: (provider: string, summary: string) => string;
    /** The receipt once the person has answered that card. */
    released: (outcome: "sent" | "not-sent" | "unknown" | "no-longer-due" | "refused", provider: string) => string;
    problemTitle: string;
    problem: (provider: string, summary: string, problem: DeliveryProblem, count: number) => string;
  };
  /** What the host says in a conversation about a channel bound to it: a reply it did not send, a message it lost. */
  channels: {
    /** A reply that stayed here and did not reach the channel, worded by what actually stopped it. */
    replyNotSent: (provider: string, cause: ChannelNotSentCause) => string;
    /**
     * A reply handed to the channel with no answer the node can trust; never sent again. `recorded` is whether the
     * effect ledger holds it as unknown — only then does the inbox ask about it.
     */
    replyUnknown: (provider: string, recorded: boolean) => string;
    /**
     * A message whose turn had started when the node stopped; it is not answered twice. `partlySent` is whether some of
     * Clark's reply had already reached the channel.
     */
    interrupted: (provider: string, partlySent: boolean) => string;
    /** Turn-starting messages beyond what one thread holds while it waits. */
    dropped: (provider: string, count: number) => string;
    /** The card the owner decides on: someone who is not them asked Clark to use a tool. */
    toolCard: (provider: string, label: string, tool: string) => string;
    /** The receipt when the owner refuses such a call. */
    toolRefused: string;
    /** The receipt when an approved call could not be carried on (the binding or the payload changed). */
    toolApprovedNotRun: (why: "call-changed" | "chat-gone" | "stopped") => string;
    /** The host-written line the turn after an approval answers. */
    toolApprovedLine: string;
    /** A press refused because a turn for someone who is not the owner drew the widget. */
    buttonRefused: string;
  };
}

/**
 * The map tile policy in the person's words: whose tiles, and where the key goes — never the key. `where` is already
 * worded by `keyParameter` / `keyHeader`.
 */
export interface MapTileWords {
  /** The card and row for turning tiles off. */
  off: string;
  /** The card and row for turning tiles on from `origin`; `key` says where the key goes. */
  on: (origin: string, attribution: string, maxZoom: number, key: string) => string;
  noKey: string;
  keyParameter: (name: string) => string;
  keyHeader: (name: string) => string;
  /** The provider needs a key and none is saved. */
  keyMissing: (where: string) => string;
  /** The saved key goes to this origin, and only there. */
  keySent: (origin: string, where: string) => string;
  /** The saved key was entered for another origin (`undefined`: for none), so it is not sent to `origin`. */
  keyWithheld: (boundTo: string | undefined, origin: string) => string;
  /** The receipts once a policy Clark asked for was written. */
  turnedOff: string;
  turnedOn: (origin: string) => string;
  setButKeyElsewhere: (origin: string, keyOrigin: string | undefined) => string;
  setButNoKey: (origin: string) => string;
}

/** A package's instructions enabled or disabled in one project, in the person's words. */
export interface PackageInstructionWords {
  /** The card: `name` and `version` are the package's, `project` the folder. */
  enable: (name: string, version: string, project: string) => string;
  disable: (name: string, project: string) => string;
  /** The receipts once the change Clark asked for was written. */
  enabled: (name: string, project: string) => string;
  disabled: (name: string, project: string) => string;
}

/** Where a person enters the tile key, as the settings screen names it in each language. */
const VI_MAP_KEY_PLACE = "Cài đặt → Tiện ích → Ô bản đồ";
const EN_MAP_KEY_PLACE = "Settings → Extensions → Map tiles";

/**
 * The English labels of the node's own tools, by tool name.
 *
 * Kept by name rather than beside each definition because the definition's `label` is also what the Pi SDK and the
 * Tools tab read, and those stay as they are; this is only the row a call leaves in the conversation.
 */
export const TOOL_LABELS_EN: Readonly<Record<string, string>> = {
  act_on_notice: "Act on a notice",
  allow_peer_tasks: "Let another machine run work here",
  ask_user: "Ask the user a question",
  ask_user_question: "Ask the user a question",
  read_memory: "Look up what is remembered",
  forget_memory: "Forget a note",
  read_job: "Check a package job",
  control_app: "Control the app",
  create_automation: "Create an automation",
  develop_widget: "Develop a widget from a folder",
  edit_view: "Change a view",
  find_project: "Find the project folder",
  find_runtime: "Find what is running",
  find_capabilities: "Find what could help",
  request_capability: "Ask to add a package",
  inspect_ui: "Look at the interface",
  invoke_capability: "Use something a package offers",
  list_automations: "View automations",
  list_peers: "View your paired machines",
  list_work: "View running work",
  manage_package: "Manage widget packages",
  open_homepage: "Open a site in the browser",
  perform_widget_action: "Do something a widget allows",
  place_widget: "Place a package widget in the conversation",
  read_agent_runs: "Read what coding agents did",
  read_attachment: "Read an attachment",
  read_context: "Read the context found",
  read_inbox: "Read the inbox",
  remember: "Remember something",
  report_feedback: "Report a bug or request a feature",
  request_secret: "Ask for a key",
  run_command: "Run a command",
  run_on_machine: "Run work on one of your machines",
  search_directory: "Search the package directory",
  search_files: "Search files",
  search_history: "Search this machine's history",
  set_map_tiles: "Map tiles",
  show_changelog: "See what's new in Clark",
  show_view: "Show a view",
  start_browser_task: "Work in the browser",
  draft_readme_images: "Draft a README with the selected images",
  capture_project_homepage: "Capture a public homepage and optional guide for review",
  stop_work: "Stop running work",
  terminal_open: "Open a terminal",
  terminal_read: "Read the terminal",
  terminal_run: "Run a command in the terminal",
  update_automation: "Change an automation",
  use_coding_agent: "Hand work to a coding agent",
  where_is_work: "See which machine is doing the work",
};

const VI_EFFECT_CATEGORY: Record<EffectCategory, string> = {
  read: "đọc dữ liệu",
  "local-write": "thay đổi tệp trên máy này",
  "external-write": "gửi thay đổi ra ngoài máy này",
  destructive: "thực hiện một thao tác không thể hoàn tác",
  financial: "thực hiện một giao dịch tài chính",
  communication: "gửi một liên lạc (email, tin nhắn, ...)",
  "media-capture": "ghi âm hoặc quay hình",
};

const EN_EFFECT_CATEGORY: Record<EffectCategory, string> = {
  read: "read data",
  "local-write": "change files on this machine",
  "external-write": "send changes outside this machine",
  destructive: "do something that cannot be undone",
  financial: "make a financial transaction",
  communication: "send a message (email, chat, ...)",
  "media-capture": "record audio or video",
};

/** A size to weigh against the room on a disk, never shown as nothing. */
const sizeWords = (bytes: number, locale: AppIntentLocale): string =>
  bytes < 1e9
    ? `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(Math.max(0.1, bytes / 1e6))} MB`
    : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(bytes / 1e9)} GB`;

const VI: HostText = {
  captures: {
    protectedShot: (handback) =>
      `Dashboard cần chính bạn đăng nhập nên tui không tự mở. Hãy bấm “Thêm ảnh dashboard” trong bản xem trước${handback ? " hoặc xác nhận ở cửa sổ dòng lệnh của máy này" : ""}. Bỏ qua bước này thì các ảnh kia vẫn dùng được.`,
    shotEdits: {
      clarify: "Bạn muốn đổi gì? Hãy nói số của ảnh, ví dụ “đổi chỗ ảnh 1 và ảnh 2” hoặc “bỏ ảnh 2”.",
      unmatched: "Tui chưa xác định được bộ ảnh nào đang mở. Bạn hãy dùng các nút ở bản xem trước, hoặc mở bản xem trước rồi bật lại mic.",
      unconfirmed: "Tui chưa xác nhận được thay đổi. Hãy xem lại bản xem trước rồi hãy thử tiếp.",
      outcome: (edit, outcome, count) => {
        const asked = edit === "undo" ? [] : "omit" in edit ? [edit.omit] : "restore" in edit ? [edit.restore] : edit.swap;
        const names = { home: "trang chủ", guide: "trang hướng dẫn", pricing: "trang giá", dashboard: "dashboard" };
        const named = (ref: (typeof asked)[number]) => typeof ref === "number" ? String(ref) : names[ref];
        switch (outcome) {
          case "applied":
            if (edit === "undo") return "Đã hoàn tác.";
            if ("restore" in edit) return "Đã lấy lại ảnh.";
            return "omit" in edit ? `Đã bỏ ảnh ${named(edit.omit)}.` : `Đã đổi chỗ ảnh ${named(edit.swap[0])} và ảnh ${named(edit.swap[1])}.`;
          case "missing": {
            if (edit !== "undo" && "restore" in edit) return "Tui không rõ bạn muốn lấy lại ảnh nào. Hãy nói tên trang, ví dụ “lấy lại ảnh trang chủ”.";
            const page = asked.find((ref) => typeof ref === "string");
            if (page) return `Bộ này không có ảnh ${named(page)}. Tui chưa đổi gì.`;
            return `Không có ảnh số ${asked.find((ref) => typeof ref === "number" && ref > count) ?? asked[0]}. Bộ này có ${count} ảnh, tui chưa đổi gì.`;
          }
          case "last": return "Đây là ảnh cuối cùng của bộ này nên tui không bỏ. Tui chưa đổi gì.";
          case "present": return "Ảnh đó vẫn đang ở trong bộ. Tui chưa đổi gì.";
          case "nothing": return edit !== "undo" && "restore" in edit ? "Chưa bỏ ảnh nào khỏi bộ này." : "Không có thay đổi nào để hoàn tác.";
          case "unavailable": return "Bộ ảnh này không còn dùng được. Tui chưa đổi gì.";
        }
      },
    },
  },
  miniApp: {
    metrics: {
      completed: { label: "Hoàn thành", hint: "việc đã xong trong kỳ" },
      pending: { label: "Đang mở", hint: "mọi trạng thái chưa kết thúc" },
      failed: { label: "Thất bại", hint: "việc không thành công trong kỳ" },
      created: { label: "Tạo mới", hint: "việc được tạo trong kỳ" },
    },
    outcomes: { completed: "Hoàn thành", failed: "Thất bại", cancelled: "Đã huỷ" },
    definitions: {
      completedAt: "lần cập nhật cuối của việc đã xong (không có mốc hoàn thành riêng)",
      pending: "việc chưa xong, chưa hỏng và chưa bị huỷ",
    },
    fixed: {
      metricsTitle: "Chỉ số",
      imageTitle: "Hình ảnh đã nhập",
      ctaLabel: "Lưu bản xem",
      ctaDescription: "Lưu khoảng thời gian đang xem và ghim lại.",
    },
    slotTitle: { trend: "Xu hướng theo ngày", table: "Bảng số liệu", other: "Dữ liệu" },
    describeMetrics: (summary) => `Chỉ số: ${summary}.`,
    describeTrend: (total) => `Xu hướng theo ngày, tổng ${total} việc hoàn thành trong kỳ.`,
    describeSavedRows: (title, rows) => `${title}. Dữ liệu đã lưu gồm ${rows} dòng.`,
    describeCalendar: (events) => `Lịch có ${events} sự kiện trong kỳ.`,
    describeImage: (alt) => `Hình ảnh đã nhập: ${alt}`,
    templateTitle: { overview: "Tổng quan", focused: "Xu hướng", agenda: "Lịch" },
    templateSummary: (title, completed, pending) => `${title}: ${completed} việc hoàn thành, ${pending} đang mở trong kỳ.`,
    agendaSummary: (events) => `Lịch tháng này có ${events} sự kiện đã nhập.`,
    layoutTitle: "Bảng điều khiển",
    bindings: {
      periodChange: "Đổi khoảng thời gian",
      dateSelect: "Chọn ngày",
      viewSave: "Lưu bản xem",
      stateEvent: "Cập nhật trạng thái bề mặt",
      chartView: "Giữ cách xem biểu đồ",
      documentPage: "Giữ trang đang đọc",
      data: {
        "data.edit": "Ghi một chỉnh sửa vào các dòng của bề mặt",
        "data.propose": "Ghi một đề xuất chờ duyệt vào bề mặt",
        "data.apply": "Áp dụng thay đổi đang chờ",
        "data.discard": "Bỏ thay đổi đang chờ",
        "data.undo": "Hoàn tác chỉnh sửa",
        "data.redo": "Làm lại chỉnh sửa",
      },
    },
  },
  background: {
    noModel: "Clark chưa có model để chạy việc nền",
    dequeued: (title) => `Đã bỏ việc nền “${title}” khỏi hàng chờ trước khi nó bắt đầu; không có gì được chạy.`,
    doneNotice: (title) => `Việc nền đã xong: ${title}`,
    stoppedNotice: (title) => `Việc nền đã dừng: ${title}`,
    failedNotice: (title) => `Việc nền không xong: ${title}`,
    stoppedReply: (title) => `Đã dừng việc nền “${title}” theo yêu cầu. Kết quả dở dang không được giữ lại.`,
    failedReply: (reason) => `Việc nền không xong: ${reason}. Bạn có thể yêu cầu lại, hoặc chia nhỏ việc này.`,
    failed: "Việc nền không xong vì có lỗi khi chạy. Bạn có thể yêu cầu lại, hoặc chia nhỏ việc này.",
    deadline: (limit) => `việc nền chạy quá ${limit} nên đã bị dừng`,
    closing: "Clark đang tắt nên việc này chưa được bắt đầu. Nhắn lại sau khi Clark chạy lại.",
    queueFull: (running, queued) =>
      `Clark đang bận: ${String(running)} việc nền đang chạy và ${String(queued)} việc đang chờ, là mức tối đa. Việc này chưa được bắt đầu; hãy dừng bớt một việc hoặc thử lại sau.`,
    alsoRunning: (refusal, running) => `${refusal} Đang chạy: ${running}.`,
    retrying: (title) => `Đang chạy lại việc nền “${title}”; kết quả sẽ báo ở đây.`,
    retryMissing: "Clark không còn bản ghi của việc này, nên không chạy lại được.",
    retryNotRetryable: "Chỉ chạy lại được việc nền đã dừng hoặc không xong; việc này đã xong, còn đang chạy, hoặc không phải việc nền.",
    retryAlreadyDone: "Việc này đã được chạy lại rồi.",
    retryConversationGone: "Hội thoại của việc này đã bị xoá, nên không chạy lại được.",
    rebootRerun: (title, queued) =>
      `Clark vừa khởi động lại khi việc nền “${title}” ${queued ? "đang chờ đến lượt" : "đang chạy"}. Việc này chỉ đọc, không thay đổi gì bên ngoài, nên tui đang chạy lại nó một lần; kết quả sẽ báo ở đây.`,
    rebootLost: (title, queued) =>
      `Clark đã khởi động lại khi việc nền “${title}” ${queued ? "đang chờ đến lượt" : "đang chạy"}, nên việc đó chưa xong và chưa có kết quả. Nhắn lại nếu bạn vẫn cần, tui sẽ chạy lại.`,
    rebootContinue: (title, queued) =>
      `Clark vừa khởi động lại khi việc nền “${title}” ${queued ? "đang chờ đến lượt" : "đang chạy"}. Tui đang làm tiếp từ chỗ đã lưu; kết quả sẽ báo ở đây.`,
  },
  duration: (ms) => (ms < 60_000 ? `${String(Math.max(1, Math.round(ms / 1_000)))} giây` : `${String(Math.round(ms / 60_000))} phút`),
  tasks: {
    gitTitle: "Thay đổi trong Git",
    patchReviewTitle: "Rà soát bản vá với Pi",
    patchReviewSummary: "Pi đã đọc bản vá ở phiên bản ghi bên dưới. Hãy kiểm tra nhận xét trước khi sử dụng. Chưa có thay đổi nào được áp dụng.",
    patchReviewFailed: "Không thể trả kết quả rà soát cho đúng phiên bản này. Tệp vẫn nguyên vẹn. Hãy đối chiếu lại và kiểm tra quyền truy cập cùng cấu hình mô hình.",
    gitWorkerUsage: (tokens, usd, agent = "Pi") => {
      const count = tokens ? `dùng ${tokens.toLocaleString("vi-VN")} token` : "chưa có số token";
      const cost = usd ? `chi phí mô hình ước tính ${usd.toLocaleString("vi-VN", { maximumSignificantDigits: 4 })} USD` : "chưa có ước tính chi phí mô hình";
      return `Lần chạy ${agent} này ${count}, ${cost}.`;
    },
    gitSummary: "Kiểm tra xem mã nguồn có thay đổi từ khi tác vụ kết thúc không. Kết quả đối chiếu không thay thế việc duyệt mã.",
    draftTitle: "Bản nháp README.md",
    draftFiles: "Các tệp đã thay đổi",
    draftUndone: "Đã khôi phục README.md và xóa các ảnh vừa thêm trong bản sao riêng. Thư mục gốc vẫn giữ nguyên.",
    undoDraftGoal: (name, count) => `Khôi phục README.md và xóa ${count} ảnh vừa thêm trong bản sao riêng của ${name}.`,
    draftSummary: (count) => `Đã thêm ${count} ảnh và kiểm tra cách hiển thị ở chiều rộng 390 và 1280 px. Thư mục gốc vẫn giữ nguyên.`,
    draftKept: (count) => `${count} ảnh đã chọn có sẵn trong README nên không thêm lại.`,
    draftFailed: {
      changed: {
        why: "Ảnh hoặc dự án đã thay đổi sau khi bạn yêu cầu, hoặc Clark không còn đọc được.",
        next: "Hãy đính kèm lại ảnh rồi yêu cầu lại.",
      },
      pictures: {
        why: "Clark không dùng được các ảnh này.",
        next: "Hãy chọn từ một đến tám ảnh PNG khác nhau, có nội dung, tổng cộng không quá 8 MiB rồi yêu cầu lại.",
      },
      browser: {
        why: "Clark không mở được Chromium trên máy này để kiểm tra ảnh.",
        next: "Hãy kiểm tra phần cài đặt Chromium, đính kèm lại ảnh rồi yêu cầu lại.",
      },
      layout: {
        why: "Clark không kiểm tra được cách ảnh hiển thị trong README này, có thể vì mã HTML trong đó.",
        next: "Hãy làm gọn phần đó và commit rồi yêu cầu lại, hoặc tự thêm ảnh.",
      },
      unconfirmed: {
        why: "Clark chưa xác nhận được thay đổi trong bản nháp.",
        next: "Hãy xem bản sao riêng trước khi yêu cầu lại.",
      },
    },
    draftAgain: "Khi muốn thử lại, hãy đính kèm lại ảnh rồi yêu cầu lại.",
    draftNotMade: (why, next) => `${why} README.md gốc vẫn giữ nguyên. ${next}`,
    refusedTilePolicy: "Đã từ chối đổi cài đặt ô bản đồ. Không có gì thay đổi.",
    refusedPackageInstructions: "Đã từ chối: hướng dẫn của gói không thay đổi.",
    refusedCapability: "Đã từ chối. Clark không dùng tính năng đó và không có gì được chạy.",
    refusedCommand: "Đã từ chối chạy lệnh đó. Không có gì được chạy.",
    projectSessionOpened: (project, relPath, kind, markers) =>
      `Đã bắt đầu làm việc trong ${project} (${relPath}). ` +
      `Thư mục đã chọn: ${project} (${kind}${markers === "" ? "" : `, dấu hiệu: ${markers}`}). ` +
      "Nếu không phải, nói \"không phải, dùng dự án X\".",
    stopped: (about) => `Đã dừng ${about}. Không có việc nào đang chạy nên không còn gì đang chờ.`,
    stopRequested: (about) =>
      `Đã ghi nhận yêu cầu dừng ${about}. Việc đang chạy vẫn có thể đang hoàn tất, nên chưa được coi là đã dừng cho tới khi nơi chạy xác nhận.`,
    workNotFound: "Không tìm thấy việc có mã này trên máy này.",
    workAmbiguous: "Nhiều việc có cùng mã. Chưa gửi yêu cầu dừng. Hãy kiểm tra lại danh sách việc đang chạy.",
    workStopFailed: "Chưa thể xác nhận yêu cầu dừng. Hãy kiểm tra trạng thái hiện tại trước khi thử lại.",
    approvalOutdated: "Việc này đã được đổi, tạm dừng hoặc xoá trong lúc chờ duyệt, nên lần duyệt này không còn đúng và việc đã dừng, không chạy gì. Lần chạy sau sẽ hỏi lại.",
    approvalExpired: "Yêu cầu duyệt đã hết hạn trước khi được quyết định, nên việc này đã dừng và không chạy gì. Bạn có thể yêu cầu lại.",
    approvalDenied: "Đã từ chối. Việc này đã dừng và không chạy gì.",
    approvalRerunning: "Đã duyệt. Việc này đang được chạy lại với quyền vừa cấp.",
    approvalWaitsItsTurn: "Đã duyệt. Việc này sẽ tự chạy khi việc đang làm kết thúc.",
    approvalNotRerun:
      "Đã duyệt, nhưng Clark chưa nhận chạy lại việc này (đang tắt, hàng đợi đã đầy, hoặc việc chưa được gán nơi chạy), nên chưa có gì được chạy. Bạn có thể yêu cầu lại.",
    settled: (outcome, about, message) => {
      const label = { succeeded: "Xong", failed: "Không xong", cancelled: "Đã hủy", uncertain: "Chưa rõ kết quả" }[outcome];
      return `${label} (${about}): ${message}`;
    },
    waitingApproval: (about, message) => `Đang chờ bạn duyệt (${about}): ${message}`,
    waitingTurn: (work) => `Việc ${work} đang chờ đến lượt vì một việc khác đang dùng thứ nó cần. Nó sẽ tự chạy khi việc kia xong; bạn vẫn có thể dừng nó.`,
    turnCame: (work) => `Đã đến lượt việc ${work}; nó đang chạy.`,
    worktreeKept: (work, places) =>
      `Việc ${work} để lại thay đổi chưa commit, nên chúng được giữ nguyên ở ${places.map((place) => `${place.path} (nhánh ${place.branch})`).join(", ")}.`,
    readmeDraftOnly: (branch) =>
      `Đây là bản nháp, chưa áp dụng: README.md gốc vẫn giữ nguyên, phần sửa nằm trong một bản sao riêng ở nhánh ${branch}. ` +
      "Bản này chưa được xem trước ở chiều rộng 390 và 1280 px và không có Hoàn tác một lần.",
    retainedCheckout: (work, path, branch) =>
      `Việc ${work} để lại bản sao ở ${path} (nhánh ${branch}). Hãy kiểm tra nội dung trước khi dùng.`,
    worktreeKeptNoticeTitle: "Bản sao làm việc còn thay đổi chưa lưu vào Git",
    worktreeKeptNoticeBody: (work) =>
      `Việc ${work} đã kết thúc nhưng để lại thay đổi chưa commit. Clark giữ nguyên, không xoá gì; vị trí có trong cuộc trò chuyện.`,
    capabilityReady: (work) => `Thứ mà việc ${work} đang chờ đã sẵn sàng, nên việc giờ chạy tiếp.`,
    skippedWaiting: (count, work) =>
      `Đã đóng ${count} việc mà không chạy vì đã chờ hơn một ngày, trong đó có ${work}. Nếu vẫn cần, hãy nhờ lại.`,
    skippedWaitingTitle: "Việc chờ quá lâu đã được đóng",
    effectRecorded: (work, quoted, landed, remaining, runGoing) => {
      const next =
        remaining > 0
          ? `Còn ${String(remaining)} thao tác khác của việc này chưa rõ kết quả.`
          : runGoing
            ? "Việc vẫn đang chạy; sẽ báo kết quả khi nó xong."
            : "Việc vẫn giữ ở trạng thái hiện tại.";
      return `Đã ghi nhận (việc ${work}): ${quoted} ${landed ? "đã có hiệu lực" : "chưa có hiệu lực"}. ${next}`;
    },
    commandInterrupted: (title, reaped) =>
      `Lệnh “${title}” đang chạy thì Clark khởi động lại${reaped ? "; tiến trình còn sót của nó đã được dừng" : ""}. Kết quả của lệnh chưa được kiểm chứng — hãy kiểm tra trạng thái trước khi chạy lại, vì lệnh có thể đã làm một phần việc.`,
    taskInterrupted: (goal) =>
      `Việc “${goal}” đang chạy thì Clark khởi động lại, nên kết quả của nó chưa rõ. Tui đã ghi việc này là “chưa rõ kết quả” và sẽ không tự chạy lại; hãy kiểm tra hoặc yêu cầu đối chiếu trước khi chạy tiếp.`,
  },
  automation: {
    anySignal: "một sự kiện",
    timer: "đến giờ đã hẹn",
    signal: (origin) => {
      if (origin.from === "webhook") return `tin mới từ nguồn “${origin.source}”`;
      if (origin.from === "other") return "một sự kiện mới";
      const thing = {
        issue: "issue", pull_request: "pull request", issue_comment: "bình luận ở issue", pull_request_review_comment: "bình luận rà soát",
        workflow_run: "lượt chạy workflow", check_suite: "lượt kiểm tra",
      }[origin.family] ?? "kho mã";
      const which = origin.id === undefined || (origin.family !== "issue" && origin.family !== "pull_request") ? "" : ` #${origin.id}`;
      return `tin từ GitHub về ${thing}${which}${origin.repository === undefined ? "" : ` ở ${origin.repository}`}`;
    },
    refused: (summary, because, refusal) => `Việc tự động "${summary}" không chạy cho ${because}: ${refusal}.`,
    refusedTitle: "Việc tự động bị từ chối",
    notStartedTitle: "Việc tự động không bắt đầu được",
    heldByStop: (summary, because) =>
      `Việc tự động "${summary}" không chạy cho ${because} vì bạn đã dừng mọi việc và chưa cho chạy lại. Lần này sẽ không chạy bù; việc tự động vẫn được giữ nguyên.`,
    heldByStopTitle: "Việc tự động bị giữ vì đang dừng",
    skipped: (summary, count) =>
      `Đã đóng ${count} lần chạy đang chờ của "${summary}" mà không chạy: chỉ lần mới nhất được chạy, và chỉ khi mới chờ chưa quá một ngày. Việc tự động vẫn được giữ nguyên.`,
    skippedTitle: "Bỏ qua các lần chạy đã chờ lâu",
    notStarted: (summary, because) =>
      summary === undefined
        ? `Lần chạy cho ${because} không bắt đầu được vì có lỗi. Lần này sẽ không chạy lại.`
        : `“${summary}” không bắt đầu được cho ${because} vì có lỗi. Lần này sẽ không chạy lại; bản thân việc tự động vẫn được giữ nguyên, và bạn có thể nhờ Clark thiết lập lại nếu lỗi lặp lại.`,
    remind: (summary, message) => `Nhắc bạn — ${summary}: ${message}`,
    parked: (summary, because, reason) =>
      `Việc tự động "${summary}" đã khớp ${because}, nhưng đang chờ: ${reason}. Nó sẽ tiếp tục khi có thứ chạy được nó.`,
    parkedTitle: "Việc tự động đang chờ",
    widened: (what) => `lượt này sẽ dùng quá những gì việc tự động được cho: ${what}`,
    waitingForCapability: "máy này chưa có thứ làm được loại việc này, hãy cài hoặc bật gói phù hợp",
    scheduledWait: {
      scope: "hãy kiểm tra lịch và quyền đọc, ghi cục bộ cho một kho mã",
      project: "hãy kiểm tra kho Git đã được lập chỉ mục và quyền truy cập thư mục",
      model: "hãy chọn mô hình và cấu hình khóa nhà cung cấp cho tác vụ lập trình",
      loading: "công cụ lập trình trên máy chưa nạp xong",
      busy: "một tác vụ khác đang dùng kho mã hoặc công cụ lập trình",
      policy: "cài đặt hiện tại chưa cho phép đọc hoặc sửa dự án",
    },
    noOriginRemote: (path, repository) => `${path} không có địa chỉ gốc (origin) nên không thể đối chiếu với ${repository}`,
    wrongClone: (path, where, expected) => `${path} là bản sao của ${where}, không phải ${expected}`,
    notGitHubRemote: "một địa chỉ không phải kho mã trên GitHub",
    noLiveGrant: (machine) => `không còn quyền nào đang hiệu lực cho phép ${machine} chạy việc này; hãy nhờ Clark thiết lập lại`,
    approvalAnswered: (summary, answer) =>
      `Việc tự động "${summary}": ${{
        granted: "bạn đã duyệt lượt chạy này; kết quả sẽ được báo riêng.",
        denied: "bạn đã từ chối, nên lượt này không chạy.",
        expired: "yêu cầu duyệt đã hết hạn, nên lượt này không chạy.",
        none: "lượt này không còn chờ bạn duyệt.",
      }[answer]}`,
    startedAsking: (summary, because) =>
      `Việc tự động "${summary}" đã khớp ${because}, nhưng chưa chạy: đang chờ bạn duyệt trong hộp thư.`,
    started: (summary, because, peer) =>
      `Việc tự động "${summary}" bắt đầu vì ${because} và đang chạy trên ${peer ?? "máy này"}.`,
    deadSignalTitle: "Có một sự kiện không xử lý được",
    deadSignal: (what) => `Clark nhận được ${what} nhưng thử nhiều lần vẫn không xử lý được. Sự kiện được giữ lại và chưa có gì được chạy.`,
  },
  toolLabel: (_name, label) => label,
  questions: {
    answered: (prompt) => `Trả lời: ${prompt}`,
    skipped: (prompt) => `Bỏ qua: ${prompt}`,
    skippedResult: "Người dùng đã bỏ qua câu hỏi này.",
    askedAgain: (prompt) => `Hỏi lại: ${prompt}`,
    askedAgainResult: "Câu hỏi đã hết hạn được hỏi lại.",
    expired: "Câu hỏi đã hết hạn",
    expiredResult: "Câu hỏi hết hạn mà không có câu trả lời.",
  },
  delegation: {
    unnamedMachine: "máy chưa đặt tên",
    waitingApproval: (work, peer, why) =>
      `Việc ${work} trên ${peer} đang chờ chủ của ${peer} duyệt${why === "" ? "" : `: ${why}`}. ` +
      `Chỉ họ quyết định được; nếu họ duyệt, việc tiếp tục ở đó. Bạn vẫn có thể dừng nó từ đây.`,
    waitingApprovalTitle: "Việc đang chờ chủ máy kia duyệt",
    waitingCapability: (work, peer) =>
      `Việc ${work} đã tới ${peer} nhưng chưa chạy: ${peer} lúc này chưa sẵn sàng cho loại việc này. ` +
      `Việc được giữ ở đó và tự chạy khi ${peer} sẵn sàng; bạn vẫn có thể dừng nó từ đây.`,
    waitingCapabilityTitle: "Việc đang chờ máy kia sẵn sàng",
    approvedThere: (work, peer) => `Chủ của ${peer} đã duyệt; việc ${work} tiếp tục chạy trên ${peer}.`,
    capabilityReadyThere: (work, peer) => `${peer} đã sẵn sàng; việc ${work} bắt đầu chạy ở đó.`,
    ranThere: (peer, message) => `trên ${peer}: ${message}`,
    notRunThere: (peer, message) => `${peer} không chạy việc này: ${message}`,
    peerAnswers: {
      declined: "chủ máy đã từ chối, nên không có gì được chạy",
      undecided: "chủ máy chưa quyết định kịp, nên không có gì được chạy",
      restarted: "ClarkCant trên máy đó đã khởi động lại giữa chừng, nên kết quả chưa rõ; việc không tự chạy lại",
      notAllowed: "chủ máy đó chưa cho phép máy này chạy việc ở đó",
      revoked: "chủ máy đó đã thu hồi quyền chạy việc ở đó",
      expired: "quyền chạy việc ở đó đã hết hạn",
      outside: "việc cần một thư mục nằm ngoài những gì chủ máy đó cho phép",
      unreadable: "Clark ở đó không đọc được yêu cầu này; hãy cập nhật Clark trên cả hai máy",
      stopped: "đã dừng theo yêu cầu",
      stoppedEarly: "đã dừng trước khi việc bắt đầu",
    },
    peerNotReady: "máy đó hiện chưa sẵn sàng cho loại việc này",
    peerRunsUsedUp: (runs) => `chủ máy đó chỉ cho chạy ${String(runs)} lần, và đã dùng hết`,
    keptThere: (files) => `Không gửi về: ${files}`,
    keptBecause: {
      tooMany: (most) => `quá ${most} tệp`,
      type: (type) => `loại ${type} không được gửi về`,
      tooLarge: (bytes) => `lớn hơn ${bytes} byte`,
      unreadable: () => "không còn đọc được",
      changed: () => "đã đổi sau khi việc ghi nó",
      overTotal: (bytes) => `vượt ${bytes} byte cho cả việc`,
    },
    filesStayThere: "Tệp việc này ghi vẫn ở lại máy đó: chủ máy đó chưa cho phép gửi tệp về.",
    refusedByPeer: (peer) => `${peer} từ chối nhận việc này nên nó không chạy ở đó`,
    neverSent: (peer) => `không gửi được việc này tới ${peer} vì không liên lạc được; việc chưa từng rời máy này nên nó không chạy ở đó`,
    undeliveredHandOver: (peer) => `không gửi được việc này tới ${peer} sau nhiều lần thử; không rõ nó đã chạy ở đó hay chưa`,
    undeliveredStop: (peer) => `không gửi được yêu cầu dừng tới ${peer} sau nhiều lần thử; không rõ việc ở đó đã dừng hay chưa`,
    resultLost: (peer) => `kết quả của việc này từ ${peer} bị mất trên đường gửi về sau nhiều lần thử; không rõ việc ở đó đã xong hay chưa`,
    pairingEnded: (peer) => `${peer} không còn ghép với máy này nên sẽ không báo gì thêm về việc này; không rõ việc ở đó đã xong hay chưa`,
    handOverNoticeTitle: "Việc một máy khác giao",
    notAllowed: (peer, summary) =>
      `${peer} muốn chạy việc ${summary} trên máy này, nhưng bạn chưa cho phép máy đó chạy việc ở đây nên việc không chạy. ` +
      "Nếu muốn, hãy nói với Clark những thư mục và quyền máy đó được dùng.",
    outsideAllowance: (peer, summary, path) => `${peer} muốn chạy việc ${summary} ở ${path}, ngoài những gì bạn cho máy đó, nên việc không chạy.`,
    holdsClarkData: (path) =>
      `Chưa cho phép gì: ${path} là hoặc chứa thư mục dữ liệu của Clark, nơi giữ khoá và toàn bộ cuộc trò chuyện của bạn, nên không máy nào khác được vào. Hãy chọn một thư mục dự án khác.`,
    handedOverWaiting: (peer, summary) =>
      `${peer} giao việc ${summary}, nhưng máy này lúc này chưa sẵn sàng cho loại việc đó. ` +
      "Việc được giữ và tự chạy trong phạm vi bạn đã cho phép khi máy sẵn sàng.",
    handedOverRunning: (peer, summary) => `${peer} giao việc ${summary}; nó đang chạy trên máy này trong phạm vi bạn đã cho phép.`,
  },
  files: {
    summary: (parts) => `Tệp: ${parts}.`,
    notOffered: (name) => `chưa nhận được đề nghị gửi ${name}`,
    received: (name) => `đã nhận ${name}`,
    downloading: (name) => `đang tải ${name} về`,
    notTaken: (name) => `không nhận ${name} vì ngoài những gì việc này được phép gửi về`,
    notReceived: (name) => `không tải được ${name}`,
    receivedLater: (name, peer, work) => `Đã nhận tệp ${name} từ ${peer} cho việc ${work}.`,
    failedLater: (name, peer, work) => `Không nhận được tệp ${name} từ ${peer} cho việc ${work}. Bạn có thể yêu cầu chạy lại việc.`,
    receivedEvidence: (name, bytes, peer) => `${name} (${String(bytes)} byte) từ ${peer}, đúng bản máy đó đã báo`,
  },
  fileSearch: {
    needsQuery: "Cần một chuỗi để tìm.",
    found: (count, query) => `${String(count)} kết quả cho "${query}":`,
    nothing: (query, scanned) => `Không tìm thấy "${query}". ${scanned}`,
    scanned: (files, folders) => `Đã quét ${String(files)} tệp trong ${String(folders)} thư mục.`,
    stoppedBy: { results: "đã đủ số kết quả", files: "đã chạm trần số tệp", budget: "hết thời gian cho phép", limit: "chạm một giới hạn" },
    stoppedEarly: (why) => `Đã dừng vì ${why} trước khi quét hết.`,
    stoppedWithMore: (why) => `Đã dừng vì ${why}; còn nữa.`,
    line: (number) => `dòng ${String(number)}`,
    lineWithheld: "không hiện vì dòng này có khóa hoặc mật khẩu",
    stayedInside:
      "Chỉ tìm trong các thư mục được phép và các dự án đã biết; phần còn lại của máy chưa được xem. Nếu người dùng đã yêu cầu tìm trên cả máy, hãy gọi lại với `wholeMachine`: họ sẽ được hỏi.",
    noFolders:
      "Chưa có thư mục hay dự án nào được phép tìm, nên chưa tìm ở đâu cả. Nếu họ đã yêu cầu tìm trên cả máy, hãy gọi lại với `wholeMachine`: họ sẽ được hỏi.",
    machineCard: (query, namesOnly) =>
      `Tìm “${query}” trong ${namesOnly ? "tên" : "tên và nội dung"} tệp trên cả máy này, kể cả ngoài các thư mục Clark được phép dùng. ` +
      `Đường dẫn${namesOnly ? "" : " và dòng khớp"} sẽ được gửi cho mô hình đang trả lời. Quyền này chỉ dùng cho lần tìm này; tệp chứa khóa hoặc mật khẩu không bao giờ được mở.`,
    machineRan: (count, query) => `Đã tìm “${query}” trên cả máy: ${String(count)} kết quả`,
    machineDenied: "Đã từ chối: không tìm trên cả máy.",
    machineRefusedByPolicy: "Quyền hiện tại không cho Clark tìm trên cả máy, nên chưa tìm gì cả. Bạn đổi lại trong Cài đặt → Kiểm soát nếu muốn.",
    machineContinues: "Lần tìm trên cả máy đã được duyệt và đã xong.",
    queryTooLong: (most) => `Chuỗi tìm trên cả máy dài tối đa ${String(most)} ký tự. Chưa tìm gì cả; hãy rút ngắn rồi thử lại.`,
  },
  approvals: {
    credential: {
      saved: (names) => `Đã lưu khoá “${names}”. Giá trị không nằm trong cuộc trò chuyện.`,
      expired: (names) => `Yêu cầu nhập khoá “${names}” đã hết hạn, chưa có gì được lưu từ thẻ này.`,
    },
    effectCategory: VI_EFFECT_CATEGORY,
    categoryEffect: (category) => `một thao tác ${VI_EFFECT_CATEGORY[category]}`,
    needsApproval: (effect) =>
      `Cần được duyệt trước khi thực hiện: ${effect}. Việc chưa chạy; ` +
      `nếu được duyệt việc sẽ tiếp tục, nếu bị từ chối hoặc hết hạn thì việc sẽ dừng hẳn.`,
    browserTask: (hosts, request) => `dùng trình duyệt trên ${hosts} cho việc “${request}”`,
    capabilityCall: (summary, ref) => `Gọi ${summary} (${ref})`,
    widgetCapabilityCall: (summary, ref, widget, press) =>
      `Gọi ${summary} (${ref}): mã của widget “${widget.name}”${widget.packageId === undefined ? "" : ` (gói ${widget.packageId})`} yêu cầu ${
        press === "fresh" ? "sau một lần bấm bên trong widget" : press === "used" ? "sau một lần bấm bên trong widget mà một thao tác khác đã dùng" : "khi không có lần bấm nào bên trong widget"
      }`,
    commandCard: (cwd) => `Chạy một lệnh trong ${cwd}`,
    commandCardNewFolder: (cwd) => `Tạo thư mục ${cwd} rồi chạy một lệnh trong đó`,
    commandSecret: (name, variable) => `Lệnh được đưa khoá “${name}” qua biến môi trường ${variable}; giá trị của khoá không hiện ra ở đâu.`,
    approvedNotRun: (code) => `Đã duyệt, nhưng không có gì được thực hiện (${code}). Hãy yêu cầu lại nếu bạn vẫn muốn làm việc này.`,
    approvedUnfinished: "Đã duyệt, nhưng việc này bị ngắt giữa chừng nên chưa rõ kết quả. Hãy kiểm tra trước khi yêu cầu lại.",
    commandReach: {
      alsoRead: (folders) => `Riêng lệnh này còn được đọc: ${folders.join(", ")}. Quyền này hết khi lệnh kết thúc.`,
      wholeMachine:
        "Riêng lệnh này không bị giữ trong thư mục dự án: nó đọc và sửa được mọi thứ trên máy này mà bạn đọc và sửa được. Quyền này hết khi lệnh kết thúc.",
      unisolated: (why) =>
        `Máy này không giữ được lệnh trong thư mục dự án (${why}), nên lệnh có thể chạm tới mọi thứ bạn chạm tới được. Bạn có thể quyết định một lần trong Cài đặt → Kiểm soát.`,
    },
    homepage: {
      card: (address, computer) => `Mở ${address} trong trình duyệt trên máy “${computer}”`,
      handed: (address, computer) => `Đã chuyển ${address} cho trình duyệt trên máy “${computer}”. Clark không nhìn thấy trang đã tải xong hay chưa.`,
      noBrowser: (address, computer) => `Máy “${computer}” không có trình duyệt nào để mở trang, nên chưa có gì được mở. Bạn mở liên kết này nhé: ${address}`,
      elsewhere: (address, computer) => `Clark đang chạy trên máy “${computer}”, còn bạn đang dùng trình duyệt ở máy khác, nên chưa có gì được mở. Bạn mở liên kết này nhé: ${address}`,
      failed: (address, computer) => `Máy “${computer}” không chuyển được địa chỉ cho trình duyệt, nên chưa chắc có gì được mở. Bạn mở liên kết này nhé: ${address}`,
      refusedByPolicy: (address) => `Quyền hiện tại không cho Clark mở trang, nên chưa có gì được mở. Bạn có thể tự mở liên kết này: ${address}`,
      denied: "Đã từ chối: không mở trang nào.",
    },
    isolationGap: {
      platform: "hệ điều hành này không có cơ chế cô lập mà Clark dùng được",
      "not-installed": "chưa cài công cụ cô lập, chẳng hạn bubblewrap",
      refused: "hệ thống từ chối việc cô lập khi Clark thử",
      "turned-off": "việc cô lập đã bị tắt trên máy đang chạy Clark",
    },
    isolationTask: ({ goal, command, cwd, why }) =>
      `Một việc nền muốn chạy lệnh trong ${cwd}, bắt đầu bằng: ${command}\n` +
      `Máy này không giữ được lệnh trong thư mục dự án (${why}), nên các lệnh của việc này có thể chạm tới mọi thứ bạn chạm tới được. ` +
      `Duyệt là cho phép cả việc này.\nViệc cần làm: ${goal}`,
    isolationTaskParked:
      "Máy này không giữ được lệnh trong thư mục dự án, nên việc dừng lại chờ bạn cho phép chạy lệnh. Hãy trả lời trong hộp thư, việc sẽ tự chạy tiếp.",
    isolationAlreadyAsked:
      "Chưa chạy lệnh này. Cuộc trò chuyện này đã có một thẻ hỏi người dùng có cho chạy lệnh khi máy không cô lập được hay không, " +
      "và họ chưa trả lời. Đừng gọi thêm lệnh trong lượt này. Khi họ duyệt thẻ đó, cuộc trò chuyện tự tiếp tục và bạn đề xuất lại lệnh này.",
    isolationRemembered:
      "Từ giờ Clark chạy lệnh trên máy này mà không hỏi lại về việc cô lập. Bạn đổi lại được trong Cài đặt → Kiểm soát.",
    permissionRemembered: (scope) =>
      (scope === "session"
        ? "Đã ghi nhớ quyền này cho cuộc trò chuyện này, tối đa 12 giờ."
        : "Đã ghi nhớ quyền này.") + " Bạn thu hồi được bằng /policy hoặc trong Cài đặt → Kiểm soát.",
    publicationDecided: "Bạn đã duyệt việc đẩy nhánh",
    isolationFailed: "máy này không cô lập được lệnh trong thư mục dự án như đã định, nên không có gì được chạy",
    strayHomeFile: "Lưu ý: lệnh đã ghi vào thư mục home riêng của nó, và tệp này không được giữ lại:",
    terminalScope: (project) =>
      `Terminal này do Clark mở và chỉ thấy dự án ${project}. Để dùng cả máy, hãy tự mở một terminal của bạn.`,
    commandRan: (cwd) => `Chạy lệnh trong ${cwd}`,
    capabilityRan: (outcome, name) => {
      const what = name === undefined ? "tính năng của gói" : `“${name}”`;
      return outcome === "job" ? `Đã bắt đầu ${what}` : outcome === "done" ? `Đã chạy ${what}` : `Không chạy được ${what}`;
    },
    exitEvidence: (exitCode, took) => `Lệnh thoát với mã ${exitCode ?? "không rõ"} sau ${took}.`,
    timedOutEvidence: (took) => `Lệnh bị dừng sau ${took} vì vượt thời gian cho phép.`,
    foundFrom: (where, relPath) => `được tìm thấy từ “${where}” (${relPath})`,
    commandVerdict: (command, ended, exitCode, durationMs) =>
      `\`${command}\` ${
        ended === "stopped"
          ? `bị dừng theo yêu cầu sau ${durationMs} ms`
          : ended === "timed-out"
            ? `hết thời gian sau ${durationMs} ms và bị dừng`
            : `thoát với mã ${exitCode ?? "không rõ"} sau ${durationMs} ms`
      }.`,
    installCard: (name, version, riskTier) => `cài ${name} ${version} (${riskTier})`,
    turnOnPartsCard: (name, version, parts, riskTier) => `bật phần mới của ${name} ${version}: ${parts} (${riskTier})`,
    devSessionCard: (name, version, riskTier) =>
      `chạy ${name} ${version} từ thư mục đang phát triển, tự cập nhật khi mã thay đổi trong cùng phạm vi truy cập (${riskTier})`,
    devSessionWidened: (name, generation, added) =>
      `Bản dựng ${String(generation)} của ${name} được truy cập nhiều hơn bản trước (${added}). Chính sách thực thi của bạn cho phép cài mà không hỏi, nên bản này đang chạy; mọi thay đổi đã được ghi lại.`,
    devSessionRootNotOwned: (root, workspace) =>
      `Clark chỉ tự phát triển widget trong không gian widget của mình (${workspace}) và trong những thư mục bạn đã chọn; ${root} không thuộc chỗ nào trong đó, nên chưa có gì được bắt đầu. Để phát triển thư mục đó ở đây, hãy tự chọn nó: bấm “Phát triển thư mục này” trên thẻ, hoặc gõ /develop rồi đến đường dẫn của thư mục.`,
    devBuildDenied: "bạn đã từ chối chạy bản dựng này, nên bản trước vẫn chạy",
    devBuildExpired: "không ai trả lời câu hỏi về bản dựng này kịp lúc, nên bản trước vẫn chạy",
    devBuildNotActive: "việc cài đặt đã được ghi lại, nhưng bản dựng này không phải bản đang chạy",
    grantCard: (ref, name, version) => `cấp quyền ${ref} cho ${name} ${version}`,
    noOutput: "Không có output.",
    truncated: "\n… (đã cắt bớt)",
    refusedWhileStopping: "Clark đang tắt nên lệnh không được chạy; không có gì được thực hiện",
    didNotStart: (cause) => `không chạy được lệnh: ${cause}`,
    mapTiles: {
      off: "Tắt ô bản đồ: bản đồ chỉ dùng nền ngoại tuyến",
      on: (origin, attribution, maxZoom, key) => `Bật ô bản đồ từ ${origin} (${attribution}, zoom tối đa ${String(maxZoom)}; ${key})`,
      noKey: "không gửi khóa",
      keyParameter: (name) => `tham số ${name}`,
      keyHeader: (name) => `header ${name}`,
      keyMissing: (where) =>
        `cần khóa qua ${where}, nhưng chưa có khóa nào được lưu: bản đồ chỉ dùng nền ngoại tuyến cho tới khi người dùng nhập khóa trong ${VI_MAP_KEY_PLACE}`,
      keySent: (origin, where) => `gửi khóa đã lưu cho ${origin} qua ${where}, chỉ tới ${origin}`,
      keyWithheld: (boundTo, origin) =>
        `khóa đã lưu ${boundTo === undefined ? "không gắn với nguồn nào" : `được nhập cho ${boundTo}`} nên KHÔNG được gửi tới ${origin}: ` +
        `nhà cung cấp này chạy không có khóa — bản đồ chỉ dùng nền ngoại tuyến — cho tới khi người dùng nhập lại khóa trong ${VI_MAP_KEY_PLACE}`,
      turnedOff: "Đã tắt ô bản đồ; bản đồ chỉ dùng nền ngoại tuyến",
      turnedOn: (origin) => `Đã bật ô bản đồ từ ${origin}`,
      setButKeyElsewhere: (origin, keyOrigin) =>
        `Đã đặt nhà cung cấp ô ${origin}, nhưng khóa đã lưu dành cho ${keyOrigin ?? "nguồn khác"} nên không được gửi tới đó: ` +
        `bản đồ chỉ dùng nền ngoại tuyến cho tới khi người dùng nhập lại khóa trong ${VI_MAP_KEY_PLACE}`,
      setButNoKey: (origin) =>
        `Đã đặt nhà cung cấp ô ${origin}, nhưng chưa có khóa dùng được nên bản đồ vẫn chỉ dùng nền ngoại tuyến cho tới khi ` +
        `người dùng nhập khóa trong ${VI_MAP_KEY_PLACE}`,
    },
    packageInstructions: {
      enable: (name, version, project) =>
        `Bật hướng dẫn của gói ${name} ${version} cho dự án ${project}: các quy tắc của gói được nêu khi việc chạm tới dự án này, sau hướng dẫn riêng của dự án, và không cấp quyền nào`,
      disable: (name, project) => `Tắt hướng dẫn của gói ${name} cho dự án ${project}`,
      enabled: (name, project) => `Đã bật hướng dẫn của gói ${name} cho dự án ${project}; áp dụng từ lượt sau`,
      disabled: (name, project) => `Đã tắt hướng dẫn của gói ${name} cho dự án ${project}; từ lượt sau không còn nêu nữa`,
    },
  },
  pinWords: {
    pinned: "Ghim rồi nhé. Muốn bỏ thì bấm \"Bỏ ghim\" ở khung đã ghim.",
    already: "Cái này đã được ghim rồi nên không có gì thay đổi.",
    full: "Cuộc trò chuyện này đã ghim đủ số lượng cho phép nên chưa ghim thêm. Hãy bỏ ghim một mục rồi thử lại.",
  },
  suggestions: {
    recency: { unknown: "gần đây", today: "hôm nay", yesterday: "hôm qua", thisWeek: "trong tuần này", earlier: "trước đó" },
    continuePrefix: "Tiếp tục việc: ",
    unfinishedSource: (recency) => `việc còn dang dở, ${recency}`,
    pinnedLabel: "Mở lại widget đã ghim",
    pinnedText: "Mở lại widget mà tôi đã ghim trong cuộc trò chuyện gần nhất",
    pinnedSource: (recency) => `bạn đã ghim, ${recency}`,
    latestLabel: "Mở lại cuộc trò chuyện gần nhất",
    latestText: "Cho tui xem lại cuộc trò chuyện gần nhất",
    latestSource: "tiếp tục từ chỗ đã dừng",
    memoryLabel: (text) => `Nhớ lại: ${text}`,
    memoryText: (text) => `Cho tui xem lại điều đã ghi nhớ: ${text}`,
    memorySource: (recency) => `bạn đã ghi nhớ, ${recency}`,
    projectLabel: (name) => `Mở dự án ${name}`,
    projectText: (name) => `Mở dự án ${name}`,
    projectSource: "thư mục dùng gần đây",
  },
  confirmations: {
    failed: {
      CONFIRMATION_NOT_FOUND: "Không có lời xác nhận nào đang chờ.",
      CONFIRMATION_EXPIRED: "Lời xác nhận đã quá hạn. Bạn nói lại câu lệnh nhé.",
      CONFIRMATION_ALREADY_USED: "Lời xác nhận này đã được dùng rồi.",
    },
    declined: "Tui đã bỏ qua câu lệnh đó.",
  },
  startup: {
    dataIsNewer: ({ dataDir, found, supported }) =>
      `Dữ liệu trong ${dataDir} do một phiên bản Clark mới hơn ghi (cơ sở dữ liệu phiên bản ${String(found)}, bản này đọc được tới ${String(supported)}). ` +
      "Clark chưa khởi động và chưa thay đổi gì. Hãy cập nhật Clark, hoặc khôi phục một bản sao lưu được tạo bằng phiên bản này.",
    restoreFinished: ({ dataDir, before }) =>
      `Lần khôi phục trước vào ${dataDir} bị ngắt giữa chừng; Clark vừa làm nốt.` +
      (before === undefined ? "" : ` Dữ liệu có trước khi khôi phục được giữ ở ${before}.`),
    restoreUnfinished: ({ dataDir, busy, detail, missing, list }) => {
      if (busy) return `Một bản sao lưu đang được khôi phục vào ${dataDir}, nên Clark chưa khởi động. Đợi xong rồi mở lại Clark.`;
      const why = missing !== undefined ? `: thiếu ${missing}` : detail === "" ? "" : `: ${detail}`;
      return (
        `Việc khôi phục bản sao lưu vào ${dataDir} bị ngắt trước khi xong và Clark không làm nốt được${why}. ` +
        "Clark chưa khởi động, để không bắt đầu lại với dữ liệu trống. Không có gì bị xoá: hãy sửa lỗi trên rồi mở lại Clark, " +
        `hoặc khôi phục lại một bản sao lưu; lệnh sau liệt kê các bản kèm cách khôi phục:\n  ${list}`
      );
    },
    waitingBeforeRetry: (minutes) => `Clark đợi ${String(minutes)} phút rồi mới tắt, để không chép lại dữ liệu liên tục. Sửa xong thì khởi động lại Clark ngay cũng được.`,
    copying: (dataDir) =>
      `Sau bản cập nhật này, phiên bản Clark trước đó không mở được dữ liệu nữa, nên Clark đang sao lưu ${dataDir} trước khi cập nhật. Nếu có nhiều dữ liệu, việc này mất vài phút; hãy để Clark chạy tiếp.`,
    copied: ({ folder, back }) =>
      `Bản sao lưu nằm ở ${folder}. Để quay lại phiên bản trước: tắt Clark, chạy lệnh sau, rồi mở phiên bản đó.\n  ${back}`,
    notCopied: (problem) => {
      const start = "Clark chưa khởi động và chưa thay đổi gì. Sau bản cập nhật này, phiên bản Clark trước đó không mở được dữ liệu nữa, nên phải sao lưu trước, ";
      const without = ` Để cập nhật mà không sao lưu, mở Clark một lần với ${UPDATE_WITHOUT_BACKUP}; khi đó không quay lại được.`;
      switch (problem.why) {
        case "no-space":
          return `${start}nhưng không đủ chỗ trống: ${problem.folder} cần ${sizeWords(problem.needs, "vi")} mà chỉ còn ${sizeWords(problem.free, "vi")}. Hãy dọn bớt chỗ rồi mở lại Clark.${without}`;
        case "in-use":
          return `${start}nhưng một Clark khác vẫn đang dùng ${problem.dataDir}. Hãy tắt nó rồi mở lại Clark.`;
        default:
          return `${start}nhưng không sao lưu được${problem.why === "cannot-copy" ? `: ${problem.detail}` : ""}.${without}`;
      }
    },
  },
  delivery: {
    message: (status, summary) => {
      const said = {
        succeeded: "đã xong",
        failed: "thất bại",
        uncertain: "đã dừng mà không rõ kết quả",
        "needs-input": "đang chờ bạn",
        reminded: "đến giờ nhắc",
      }[status];
      return `Clark — ${summary === "" ? "một việc tự động" : `“${summary}”`} ${said}. Mở ClarkCant để xem.`;
    },
    approval: (provider, summary) => `Gửi một dòng báo cáo của “${summary}” sang ${provider}? Nội dung sẽ gửi nằm bên dưới.`,
    released: (outcome, provider) =>
      ({
        sent: `Đã gửi sang ${provider}.`,
        "not-sent": `Đã duyệt nhưng ${provider} chưa nhận được.`,
        unknown: `Đã giao cho ${provider} nhưng không có xác nhận; Clark không gửi lại.`,
        "no-longer-due": "Không gửi: yêu cầu hoặc kênh đã thay đổi, hoặc cài đặt giờ không cho phép.",
        refused: "Đã từ chối: không có gì được gửi.",
      })[outcome],
    problemTitle: "Chưa báo được sang kênh",
    problem: (provider, summary, problem, count) => {
      const about = `Báo cáo của “${summary}” sang ${provider}`;
      switch (problem) {
        case "not-sent":
          return `${about} chưa gửi được dù Clark đã thử lại vài lần. Kết quả vẫn ở đây; hãy kiểm tra kết nối ${provider}.`;
        case "policy":
          return `${about} chưa được gửi vì cài đặt của bạn. Kết quả vẫn ở đây; đổi trong Cài đặt → Kiểm soát nếu muốn gửi.`;
        case "unknown":
          return `${about} đã được giao đi nhưng không có xác nhận, nên không rõ đã tới chưa. Clark không gửi lại; hộp thư sẽ hỏi bạn.`;
        case "rate":
          return `“${summary}” chạy quá nhiều lần nên Clark tạm không gửi sang ${provider}: tối đa 10 tin mỗi giờ. Các tin vượt mức bị bỏ; kết quả vẫn ở đây.`;
        case "stale":
          return `${String(count)} kết quả của “${summary}” không được gửi sang ${provider} vì đã kết thúc quá 24 giờ. Kết quả vẫn ở đây.`;
        case "unknown-unrecorded":
          return `${about} đã được giao đi nhưng không có xác nhận, và Clark không ghi lại được điều đó. Clark không gửi lại; bạn kiểm tra trên ${provider} giúp nhé.`;
      }
    },
  },
  channels: {
    replyNotSent: (provider, cause) => {
      const kept = "Câu trả lời vẫn ở đây.";
      switch (cause.kind) {
        case "connection-gone":
          return `Câu trả lời này chưa được gửi sang ${provider}: Clark không còn kết nối với ${provider}. ${kept} Kết nối lại ${provider} nếu muốn Clark trả lời ở đó.`;
        case "revoked":
          return `Câu trả lời này chưa được gửi sang ${provider}: kết nối ${provider} đã bị thu hồi. ${kept} Kết nối lại để Clark trả lời ở đó.`;
        case "no-adapter":
          return `Câu trả lời này chưa được gửi sang ${provider}: Clark chưa cài phần kết nối ${provider}. ${kept} Cài lại nó rồi Clark trả lời được ở đó.`;
        case "policy":
          // The policy's own reason is kept for the record and only restates that it is a setting.
          return `Câu trả lời này chưa được gửi sang ${provider} vì cài đặt của bạn. ${kept} Đổi lại trong Cài đặt → Kiểm soát nếu muốn Clark trả lời ở đó.`;
        case "provider":
          return `${provider} từ chối câu trả lời này. ${kept} Clark không tự gửi lại; hãy kiểm tra kết nối ${provider}.`;
        case "ledger":
          return `Câu trả lời này chưa được gửi sang ${provider}: Clark không ghi lại được nó, và không gửi điều gì Clark không ghi lại được. ${kept}`;
      }
    },
    replyUnknown: (provider, recorded) =>
      recorded
        ? `Câu trả lời này đã được giao cho ${provider} nhưng không nhận được xác nhận, nên không rõ nó đã tới chưa. Clark không gửi lại; hộp thư hỏi bạn nó có tới không.`
        : `Câu trả lời này đã được giao cho ${provider} nhưng không nhận được xác nhận, nên không rõ nó đã tới chưa, và Clark cũng không ghi lại được điều đó. Clark không gửi lại; bạn kiểm tra trên ${provider} giúp nhé.`,
    interrupted: (provider, partlySent) =>
      partlySent
        ? `Clark dừng khi đang trả lời một tin nhắn từ ${provider}: một phần câu trả lời đã tới đó, phần còn lại thì chưa. Tin nhắn vẫn ở đây; Clark không trả lời lại hai lần.`
        : `Một tin nhắn từ ${provider} đến ngay trước khi Clark dừng và chưa được trả lời. Tin nhắn vẫn ở đây; Clark không trả lời lại hai lần.`,
    dropped: (provider, count) =>
      `${String(count)} tin nhắn cũ từ ${provider} bị bỏ qua vì đến quá dồn dập; Clark trả lời những tin mới nhất.`,
    toolCard: (provider, label, tool) => `Một người không phải bạn trên ${provider} nhờ Clark dùng “${label}” (${tool}). Nếu duyệt, câu trả lời sẽ được gửi lại vào cuộc trò chuyện đó.`,
    toolRefused: "Đã từ chối: việc người gửi trên kênh nhờ không được làm. Không có gì được chạy.",
    toolApprovedNotRun: (why) =>
      `Đã duyệt, nhưng không làm được vì ${why === "call-changed" ? "yêu cầu đã đổi sau khi được hiện ra" : why === "stopped" ? "mọi thứ đang được dừng khẩn cấp" : "cuộc trò chuyện đã gửi yêu cầu không còn được kết nối"}. Không có gì được chạy.`,
    toolApprovedLine: "Chủ của Clark đã duyệt việc người gửi nhờ.",
    buttonRefused:
      "Nút này do một người không phải bạn nhờ tạo trên kênh, nên nó không chạy trực tiếp được. Không có gì được chạy. Hãy nhờ Clark làm nếu bạn muốn.",
  },
};

const EN: HostText = {
  captures: {
    protectedShot: (handback) =>
      `The dashboard needs your own sign-in, so I do not open it. Press “Add the dashboard picture” in the preview${handback ? ", or confirm in the terminal on this computer" : ""}. The other pictures work without it.`,
    shotEdits: {
      clarify: "What should I change? Say the number of the picture, for example “swap pictures 1 and 2” or “remove picture 2”.",
      unmatched: "I couldn’t tell which pictures are open. Use the buttons in the preview, or open the preview and turn the mic on again.",
      unconfirmed: "I couldn’t confirm the change. Check the preview before trying again.",
      outcome: (edit, outcome, count) => {
        const asked = edit === "undo" ? [] : "omit" in edit ? [edit.omit] : "restore" in edit ? [edit.restore] : edit.swap;
        const names = { home: "homepage", guide: "guide", pricing: "pricing page", dashboard: "dashboard" };
        const named = (ref: (typeof asked)[number]) => typeof ref === "number" ? `picture ${ref}` : `the ${names[ref]} picture`;
        switch (outcome) {
          case "applied":
            if (edit === "undo") return "Undone.";
            if ("restore" in edit) return "Brought the picture back.";
            if ("omit" in edit) return `Removed ${named(edit.omit)}.`;
            return edit.swap.every((ref) => typeof ref === "number") ? `Swapped pictures ${edit.swap[0]} and ${edit.swap[1]}.`
              : `Swapped ${named(edit.swap[0])} and ${named(edit.swap[1])}.`;
          case "missing": {
            if (edit !== "undo" && "restore" in edit) return "I am not sure which picture to bring back. Say the page, for example “bring back the homepage picture”.";
            const page = asked.find((ref) => typeof ref === "string");
            if (page) return `This set has no ${names[page]} picture, and I changed nothing.`;
            return `There is no picture ${asked.find((ref) => typeof ref === "number" && ref > count) ?? asked[0]}. This set has ${count === 1 ? "one picture" : `${count} pictures`}, and I changed nothing.`;
          }
          case "last": return "This is the only picture left, so I kept it. Nothing changed.";
          case "present": return "That picture is still in the set. Nothing changed.";
          case "nothing": return edit !== "undo" && "restore" in edit ? "No picture has been left out of this set." : "There is no change to undo.";
          case "unavailable": return "These pictures can’t be used any more. Nothing changed.";
        }
      },
    },
  },
  miniApp: {
    metrics: {
      completed: { label: "Completed", hint: "work finished in the period" },
      pending: { label: "Open", hint: "every state that has not ended" },
      failed: { label: "Failed", hint: "work that failed in the period" },
      created: { label: "Created", hint: "work created in the period" },
    },
    outcomes: { completed: "Completed", failed: "Failed", cancelled: "Cancelled" },
    definitions: {
      completedAt: "the last update of finished work (there is no separate finish time)",
      pending: "work that is not finished, failed or cancelled",
    },
    fixed: {
      metricsTitle: "Metrics",
      imageTitle: "Imported picture",
      ctaLabel: "Save this view",
      ctaDescription: "Save the period on screen and pin it.",
    },
    slotTitle: { trend: "Daily trend", table: "Figures", other: "Data" },
    describeMetrics: (summary) => `Metrics: ${summary}.`,
    describeTrend: (total) => `Daily trend, ${total} ${total === 1 ? "task" : "tasks"} completed in the period.`,
    describeSavedRows: (title, rows) => `${title}. Saved data with ${rows} ${rows === 1 ? "row" : "rows"}.`,
    describeCalendar: (events) => `The calendar has ${events} ${events === 1 ? "event" : "events"} in the period.`,
    describeImage: (alt) => `Imported picture: ${alt}`,
    templateTitle: { overview: "Overview", focused: "Trend", agenda: "Calendar" },
    templateSummary: (title, completed, pending) =>
      `${title}: ${completed} ${completed === 1 ? "task" : "tasks"} completed, ${pending} open in the period.`,
    agendaSummary: (events) => `This month's calendar has ${events} imported ${events === 1 ? "event" : "events"}.`,
    layoutTitle: "Dashboard",
    bindings: {
      periodChange: "Change the period",
      dateSelect: "Pick a day",
      viewSave: "Save this view",
      stateEvent: "Update the surface's state",
      chartView: "Keep how the chart is viewed",
      documentPage: "Keep the page being read",
      data: {
        "data.edit": "Write an edit into the surface's rows",
        "data.propose": "Write a proposal that waits on the surface",
        "data.apply": "Apply the waiting change",
        "data.discard": "Drop the waiting change",
        "data.undo": "Undo the edit",
        "data.redo": "Redo the edit",
      },
    },
  },
  background: {
    noModel: "Clark has no model to run background work",
    dequeued: (title) => `Took the background work “${title}” off the queue before it started; nothing ran.`,
    doneNotice: (title) => `Background work done: ${title}`,
    stoppedNotice: (title) => `Background work stopped: ${title}`,
    failedNotice: (title) => `Background work did not finish: ${title}`,
    stoppedReply: (title) => `Stopped the background work “${title}” as asked. The partial result was not kept.`,
    failedReply: (reason) => `The background work did not finish: ${reason}. You can ask again, or split it into smaller pieces.`,
    failed: "The background work did not finish because something went wrong while it ran. You can ask again, or split it into smaller pieces.",
    deadline: (limit) => `it ran for more than ${limit}, so it was stopped`,
    closing: "Clark is shutting down, so this was not started. Send it again once Clark is back.",
    queueFull: (running, queued) =>
      `Clark is busy: its background work is at the limit, with ${String(running)} running and ${String(queued)} waiting. This was not started; stop one of them or try again later.`,
    alsoRunning: (refusal, running) => `${refusal} Running: ${running}.`,
    retrying: (title) => `Running the background work “${title}” again; the result will be reported here.`,
    retryMissing: "Clark no longer has a record of that work, so it cannot run it again.",
    retryNotRetryable:
      "Only background work that was stopped or did not finish can run again; this one finished, is still running, or is not background work.",
    retryAlreadyDone: "This has already been run again.",
    retryConversationGone: "The conversation this work belonged to was deleted, so it cannot run again.",
    rebootRerun: (title, queued) =>
      `Clark restarted while the background work “${title}” was ${queued ? "waiting its turn" : "running"}. It only reads and changes nothing outside, so I'm running it once more; the result will be reported here.`,
    rebootLost: (title, queued) =>
      `Clark restarted while the background work “${title}” was ${queued ? "waiting its turn" : "running"}, so it did not finish and has no result. Send it again if you still need it and I'll run it.`,
    rebootContinue: (title, queued) =>
      `Clark restarted while the background work “${title}” was ${queued ? "waiting its turn" : "running"}. I'm continuing from where it was saved; the result will be reported here.`,
  },
  duration: (ms) => {
    if (ms < 60_000) {
      const seconds = Math.max(1, Math.round(ms / 1_000));
      return `${String(seconds)} ${seconds === 1 ? "second" : "seconds"}`;
    }
    const minutes = Math.round(ms / 60_000);
    return `${String(minutes)} ${minutes === 1 ? "minute" : "minutes"}`;
  },
  tasks: {
    gitTitle: "Git changes",
    patchReviewTitle: "Pi patch review",
    patchReviewSummary: "Pi read the patch at the revision below. Check the findings before using them. No changes were applied.",
    patchReviewFailed: "The review could not return findings for this revision. The file was left alone. Compare again and check access and model settings.",
    gitWorkerUsage: (tokens, usd, agent = "Pi") => {
      const count = tokens ? `used ${tokens.toLocaleString("en-US")} ${tokens === 1 ? "token" : "tokens"}` : "has no token count";
      const cost = usd ? `Estimated model cost is ${usd.toLocaleString("en-US", { maximumSignificantDigits: 4 })} USD.` : "No model cost estimate is available.";
      return `This ${agent} run ${count}. ${cost}`;
    },
    gitSummary: "Check whether the code has changed since the task ended. This comparison does not replace a code review.",
    draftTitle: "README.md draft",
    draftFiles: "Changed files",
    draftUndone: "Restored README.md and removed the added images in the separate checkout. Your original checkout is unchanged.",
    undoDraftGoal: (name, count) => `Restore README.md and remove ${count === 1 ? "the added image" : "the " + count + " added images"} in the separate checkout for ${name}.`,
    draftSummary: (count) => `Added ${count === 1 ? "one image" : count + " images"} and checked the layout at 390 and 1280 px. Your original checkout is unchanged.`,
    draftKept: (count) => `${count === 1 ? "One selected image was" : count + " selected images were"} already in the README and not added again.`,
    draftFailed: {
      changed: {
        why: "The pictures or the project changed after you asked, or Clark can no longer read them.",
        next: "Attach the pictures again and ask once more.",
      },
      pictures: {
        why: "Clark could not use these pictures.",
        next: "Choose one to eight different PNG pictures with something on them, 8 MiB in all, and ask again.",
      },
      browser: {
        why: "Clark could not open Chromium on this machine to check the pictures.",
        next: "Check the Chromium installation, attach the pictures again and ask once more.",
      },
      layout: {
        why: "Clark could not check how the pictures look in this README, possibly because of the HTML in it.",
        next: "Simplify that part, commit it and ask again, or add the pictures yourself.",
      },
      unconfirmed: {
        why: "Clark could not confirm the change to the draft.",
        next: "Look at the separate copy before you ask again.",
      },
    },
    draftAgain: "To try again, attach the pictures and ask once more.",
    draftNotMade: (why, next) => `${why} Your original README.md is unchanged. ${next}`,
    refusedTilePolicy: "Refused the map tile settings change. Nothing changed.",
    refusedPackageInstructions: "Refused: the package's instructions were not changed.",
    refusedCapability: "Refused. Clark did not use that feature, and nothing ran.",
    refusedCommand: "Refused to run that command. Nothing ran.",
    projectSessionOpened: (project, relPath, kind, markers) =>
      `Started working in ${project} (${relPath}). ` +
      `Folder chosen: ${project} (${kind}${markers === "" ? "" : `, markers: ${markers}`}). ` +
      "If that's the wrong one, say \"not that one, use project X\".",
    stopped: (about) => `Stopped ${about}. Nothing was running, so nothing is left waiting.`,
    stopRequested: (about) =>
      `Noted the request to stop ${about}. The running work may still be finishing, so it is not counted as stopped until where it runs confirms it.`,
    workNotFound: "No work with this ID was found on this computer.",
    workAmbiguous: "More than one item has this ID. No stop was sent. Check the current work list.",
    workStopFailed: "Could not confirm the stop request. Check the current status before trying again.",
    approvalOutdated: "What this work was for was changed, paused or removed while it waited, so that approval no longer fits and the task stopped without running anything. The next run asks again.",
    approvalExpired: "The approval request expired before anyone decided, so this stopped and nothing ran. You can ask again.",
    approvalDenied: "Denied. This stopped and nothing ran.",
    approvalRerunning: "Approved. This is running again with the permission just granted.",
    approvalWaitsItsTurn: "Approved. This starts by itself when the task running now has ended.",
    approvalNotRerun:
      "Approved, but Clark did not take this up again (it is shutting down, the queue is full, or the work has nowhere to run yet), so nothing ran. You can ask again.",
    settled: (outcome, about, message) => {
      const label = { succeeded: "Done", failed: "Did not finish", cancelled: "Cancelled", uncertain: "Outcome unknown" }[outcome];
      return `${label} (${about}): ${message}`;
    },
    waitingApproval: (about, message) => `Waiting for your approval (${about}): ${message}`,
    waitingTurn: (work) => `${work} is waiting its turn because another task is using what it needs. It starts by itself when that one ends; you can still stop it.`,
    turnCame: (work) => `It is the turn of ${work}; it is running now.`,
    worktreeKept: (work, places) =>
      `${work} left uncommitted changes, so they were kept at ${places.map((place) => `${place.path} (branch ${place.branch})`).join(", ")}.`,
    readmeDraftOnly: (branch) =>
      `This is a draft and is not applied: the original README.md is unchanged, and the edit is in a separate checkout on branch ${branch}. ` +
      "It was not previewed at 390 and 1280 px and has no one-time Undo.",
    retainedCheckout: (work, path, branch) =>
      `Clark kept the checkout of ${work} at ${path} (branch ${branch}). Check its contents before using it.`,
    worktreeKeptNoticeTitle: "A worktree still has uncommitted changes",
    worktreeKeptNoticeBody: (work) =>
      `${work} ended but left uncommitted changes. Clark kept them and deleted nothing; where they are is in the conversation.`,
    capabilityReady: (work) => `What ${work} was waiting for is ready, so it goes on now.`,
    skippedWaiting: (count, work) =>
      `${count} request(s) were closed without running because they had waited more than a day, ${work} among them. Ask again if still wanted.`,
    skippedWaitingTitle: "Old waiting work was closed",
    effectRecorded: (work, quoted, landed, remaining, runGoing) => {
      const next =
        remaining > 0
          ? `${String(remaining)} other ${remaining === 1 ? "action" : "actions"} of this work still ${remaining === 1 ? "has" : "have"} an unknown outcome.`
          : runGoing
            ? "The work is still running; its result will be reported when it finishes."
            : "The work stays as it is.";
      return `Noted (${work}): ${quoted} ${landed ? "took effect" : "did not take effect"}. ${next}`;
    },
    commandInterrupted: (title, reaped) =>
      `Clark restarted while the command “${title}” was running${reaped ? "; its leftover process was stopped" : ""}. Its result is not verified — check the state before running it again, because it may have done part of the work.`,
    taskInterrupted: (goal) =>
      `Clark restarted while task “${goal}” was running, so its outcome is unknown. I marked it “outcome unknown” and won't run it again on my own; check, or ask for a reconciliation, before carrying on.`,
  },
  automation: {
    anySignal: "an event",
    timer: "the scheduled time",
    signal: (origin) => {
      if (origin.from === "webhook") return `news from “${origin.source}”`;
      if (origin.from === "other") return "a new event";
      const thing = {
        issue: "issue", pull_request: "pull request", issue_comment: "an issue comment", pull_request_review_comment: "a review comment",
        workflow_run: "a workflow run", check_suite: "a set of checks",
      }[origin.family] ?? "a repository";
      const which = origin.id === undefined || (origin.family !== "issue" && origin.family !== "pull_request") ? "" : ` #${origin.id}`;
      return `news from GitHub about ${thing}${which}${origin.repository === undefined ? "" : ` in ${origin.repository}`}`;
    },
    refused: (summary, because, refusal) => `The automation "${summary}" did not run for ${because}: ${refusal}.`,
    refusedTitle: "An automation was refused",
    notStartedTitle: "An automation could not start",
    heldByStop: (summary, because) =>
      `The automation "${summary}" did not run for ${because}: you stopped everything and have not resumed yet. This run will not be made up later; the automation itself is kept.`,
    heldByStopTitle: "An automation was held by a stop",
    skipped: (summary, count) =>
      `${count} waiting run(s) of "${summary}" were closed without running: only the newest one runs, and only if it has waited a day or less. The automation itself is kept.`,
    skippedTitle: "Waiting runs were skipped",
    notStarted: (summary, because) =>
      summary === undefined
        ? `The run for ${because} could not start because something went wrong. It will not be retried.`
        : `“${summary}” could not start for ${because} because something went wrong. This run will not be retried; the automation itself is kept as it is, and you can ask Clark to set it up again if this keeps happening.`,
    remind: (summary, message) => `Reminder — ${summary}: ${message}`,
    parked: (summary, because, reason) =>
      `The automation "${summary}" matched ${because}, but is waiting: ${reason}. It carries on once something can run it.`,
    parkedTitle: "An automation is waiting",
    widened: (what) => `this run would reach past what the automation was given: ${what}`,
    waitingForCapability: "nothing on this machine can do this kind of work yet; install or turn on a package that can",
    scheduledWait: {
      scope: "check the schedule and the read and local write permissions for one repository",
      project: "check that the Git repository is indexed and its folder is accessible",
      model: "choose a model and configure its provider key for coding tasks",
      loading: "the local coding tools have yet to load",
      busy: "another task is using the repository or coding tools",
      policy: "your settings do not allow reading or changing the project",
    },
    noOriginRemote: (path, repository) => `${path} has no origin remote, so it cannot be checked against ${repository}`,
    wrongClone: (path, where, expected) => `${path} is a clone of ${where}, not ${expected}`,
    notGitHubRemote: "a remote that is not a GitHub repository",
    noLiveGrant: (machine) => `no live grant lets ${machine} run it any more; ask Clark to set it up again`,
    approvalAnswered: (summary, answer) =>
      `The automation "${summary}": ${{
        granted: "you approved this run; its result is reported separately.",
        denied: "you said no, so this run did not happen.",
        expired: "the approval request expired, so this run did not happen.",
        none: "this run is no longer waiting for your approval.",
      }[answer]}`,
    startedAsking: (summary, because) =>
      `The automation "${summary}" matched ${because}, but is not running yet: it is waiting for your approval in the inbox.`,
    started: (summary, because, peer) =>
      `The automation "${summary}" started because of ${because} and is running on ${peer ?? "this machine"}.`,
    deadSignalTitle: "An event could not be handled",
    deadSignal: (what) => `Clark got ${what} but could not handle it after several tries. The event is kept, and nothing ran.`,
  },
  toolLabel: (name, label) => TOOL_LABELS_EN[name] ?? label,
  questions: {
    answered: (prompt) => `Answer: ${prompt}`,
    skipped: (prompt) => `Skipped: ${prompt}`,
    skippedResult: "The question was skipped.",
    askedAgain: (prompt) => `Asked again: ${prompt}`,
    askedAgainResult: "The expired question was asked again.",
    expired: "The question expired",
    expiredResult: "The question expired without an answer.",
  },
  delegation: {
    unnamedMachine: "a machine with no name",
    waitingApproval: (work, peer, why) =>
      `${work} on ${peer} is waiting for the owner of ${peer} to approve it${why === "" ? "" : `: ${why}`}. ` +
      "Only they can decide; if they approve, the work carries on there. You can still stop it from here.",
    waitingApprovalTitle: "Work is waiting for the other machine's owner to approve it",
    waitingCapability: (work, peer) =>
      `${work} reached ${peer} but has not run: ${peer} is not ready for this kind of work right now. ` +
      `It is kept there and runs by itself once ${peer} is ready; you can still stop it from here.`,
    waitingCapabilityTitle: "Work is waiting for the other machine to be ready",
    approvedThere: (work, peer) => `The owner of ${peer} approved it; ${work} is running on ${peer} again.`,
    capabilityReadyThere: (work, peer) => `${peer} is ready now; ${work} has started running there.`,
    ranThere: (peer, message) => `on ${peer}: ${message}`,
    notRunThere: (peer, message) => `${peer} did not run this: ${message}`,
    peerAnswers: {
      declined: "its owner declined it, so nothing was run",
      undecided: "its owner did not decide in time, so nothing was run",
      restarted: "ClarkCant there restarted before it ended, so its result is not known; it does not run again by itself",
      notAllowed: "its owner has not allowed this machine to run work there",
      revoked: "its owner took back the permission to run work there",
      expired: "the permission to run work there has run out",
      outside: "the work needs a folder outside what its owner allows",
      unreadable: "Clark there could not read the request; update Clark on both machines",
      stopped: "stopped as you asked",
      stoppedEarly: "it was stopped before it started",
    },
    peerNotReady: "it is not ready for this kind of work right now",
    peerRunsUsedUp: (runs) => `its owner allows ${String(runs)} ${runs === 1 ? "run" : "runs"}, and ${runs === 1 ? "it is" : "they are"} used up`,
    keptThere: (files) => `Not sent back: ${files}`,
    keptBecause: KEPT_BECAUSE,
    filesStayThere: "The files it wrote stay on that machine: its owner has not let any be sent back.",
    refusedByPeer: (peer) => `${peer} refused to take this, so it did not run there`,
    neverSent: (peer) => `this could not be sent to ${peer} because it could not be reached; it never left this machine, so it did not run there`,
    undeliveredHandOver: (peer) => `this could not be sent to ${peer} after several tries; whether it ran there is unknown`,
    undeliveredStop: (peer) => `the request to stop could not be sent to ${peer} after several tries; whether the work there stopped is unknown`,
    resultLost: (peer) => `the result of this from ${peer} was lost on its way back after several tries; whether the work there finished is unknown`,
    pairingEnded: (peer) => `${peer} is no longer paired with this machine, so it will report nothing more about this; whether the work there finished is unknown`,
    handOverNoticeTitle: "Work another machine handed over",
    notAllowed: (peer, summary) =>
      `${peer} wants to run ${summary} on this machine, but you have not allowed that machine to run work here, so it did not run. ` +
      "If you want it to, tell Clark which folders and permissions that machine may use.",
    outsideAllowance: (peer, summary, path) => `${peer} wants to run ${summary} in ${path}, outside what you allowed that machine, so it did not run.`,
    holdsClarkData: (path) =>
      `Nothing was allowed: ${path} is, or holds, Clark's data folder, where your keys and all your conversations are, so no other machine is let into it. Choose another project folder.`,
    handedOverWaiting: (peer, summary) =>
      `${peer} handed over ${summary}, but this machine is not ready for that kind of work right now. ` +
      "It is kept and runs by itself, within what you allowed, once this machine is ready.",
    handedOverRunning: (peer, summary) => `${peer} handed over ${summary}; it is running on this machine within what you allowed.`,
  },
  files: {
    summary: (parts) => `Files: ${parts}.`,
    notOffered: (name) => `no offer to send ${name} has arrived yet`,
    received: (name) => `received ${name}`,
    downloading: (name) => `downloading ${name}`,
    notTaken: (name) => `did not take ${name}, which is outside what this task may send back`,
    notReceived: (name) => `could not download ${name}`,
    receivedLater: (name, peer, work) => `Received the file ${name} from ${peer} for ${work}.`,
    failedLater: (name, peer, work) => `Could not receive ${name} from ${peer} for ${work}. You can ask for the work to run again.`,
    receivedEvidence: (name, bytes, peer) => `${name} (${String(bytes)} bytes) from ${peer}, exactly the file it said it made`,
  },
  fileSearch: {
    needsQuery: "A search needs some text to look for.",
    found: (count, query) => `${String(count)} ${count === 1 ? "result" : "results"} for "${query}":`,
    nothing: (query, scanned) => `Nothing matches "${query}". ${scanned}`,
    scanned: (files, folders) => `Looked at ${String(files)} ${files === 1 ? "file" : "files"} in ${String(folders)} ${folders === 1 ? "folder" : "folders"}.`,
    stoppedBy: { results: "there are enough results", files: "it reached the most files one search opens", budget: "time ran out", limit: "it reached a limit" },
    stoppedEarly: (why) => `Stopped before everything was looked at, because ${why}.`,
    stoppedWithMore: (why) => `Stopped because ${why}; there may be more.`,
    line: (number) => `line ${String(number)}`,
    lineWithheld: "not shown, because this line holds a key or a password",
    stayedInside:
      "Only the authorised folders and known projects were searched; the rest of the computer was not looked at. If the user asked for the whole computer, call again with `wholeMachine`: they are asked.",
    noFolders:
      "No folder or project may be searched yet, so nothing was looked at. If they asked for the whole computer, call again with `wholeMachine`: they are asked.",
    machineCard: (query, namesOnly) =>
      `Search ${namesOnly ? "file names" : "file names and contents"} on this whole computer for “${query}”, also outside the folders Clark may use. ` +
      `The paths${namesOnly ? "" : " and matching lines"} go to the model that is answering. This covers this one search; files that hold keys or passwords are never opened.`,
    machineRan: (count, query) => `Searched the whole computer for “${query}”: ${String(count)} ${count === 1 ? "result" : "results"}`,
    machineDenied: "Refused: the whole computer was not searched.",
    machineRefusedByPolicy: "Your current permissions do not let Clark search the whole computer, so nothing was searched. You can change that in Settings → Control.",
    machineContinues: "The search of the whole computer was approved and has finished.",
    queryTooLong: (most) => `A search of the whole computer takes at most ${String(most)} characters. Nothing was searched; shorten the text and try again.`,
  },
  approvals: {
    credential: {
      saved: (names) => `Saved “${names}”. The value is not in the conversation.`,
      expired: (names) => `The request for “${names}” expired; nothing was saved from this card.`,
    },
    effectCategory: EN_EFFECT_CATEGORY,
    categoryEffect: (category) => `an action to ${EN_EFFECT_CATEGORY[category]}`,
    needsApproval: (effect) =>
      `Needs approval before it runs: ${effect}. Nothing has run yet; ` +
      "if it is approved the work carries on, and if it is denied or expires the work stops for good.",
    browserTask: (hosts, request) => `use the browser on ${hosts} for “${request}”`,
    capabilityCall: (summary, ref) => `Call ${summary} (${ref})`,
    widgetCapabilityCall: (summary, ref, widget, press) =>
      `Call ${summary} (${ref}): asked by the script of the widget “${widget.name}”${widget.packageId === undefined ? "" : ` (package ${widget.packageId})`} ${
        press === "fresh" ? "after a press inside it" : press === "used" ? "after a press inside it that another action had already used" : "with no press inside it"
      }`,
    commandCard: (cwd) => `Run a command in ${cwd}`,
    commandCardNewFolder: (cwd) => `Create the folder ${cwd} and run a command in it`,
    commandSecret: (name, variable) => `The command is given the secret “${name}” as ${variable}; the value itself is shown nowhere.`,
    approvedNotRun: (code) => `Approved, but nothing was done (${code}). Ask again if you still want it.`,
    approvedUnfinished: "Approved, but it broke off part-way, so the result is not known. Check it before asking again.",
    commandReach: {
      alsoRead: (folders) => `This one command may also read: ${folders.join(", ")}. That ends when it finishes.`,
      wholeMachine:
        "This one command is not kept inside its project folder: it can read and change everything on this machine that you can. That ends when it finishes.",
      unisolated: (why) =>
        `This machine cannot keep the command inside its project folder (${why}), so it could reach everything you can. You can decide this once in Settings → Control.`,
    },
    homepage: {
      card: (address, computer) => `Open ${address} in the browser on “${computer}”`,
      handed: (address, computer) => `Handed ${address} to the browser on “${computer}”. Clark cannot see whether the page loaded.`,
      noBrowser: (address, computer) => `“${computer}” has no browser to hand the page to, so nothing was opened. Here is the link: ${address}`,
      elsewhere: (address, computer) => `Clark runs on “${computer}” and you are at a browser on another machine, so nothing was opened. Here is the link: ${address}`,
      failed: (address, computer) => `“${computer}” could not hand the address to a browser, so the page may not have opened. Here is the link: ${address}`,
      refusedByPolicy: (address) => `Your current permissions do not let Clark open pages, so nothing was opened. You can open the link yourself: ${address}`,
      denied: "Refused: no page was opened.",
    },
    isolationGap: {
      platform: "this operating system has no isolation Clark can use",
      "not-installed": "no isolation tool such as bubblewrap is installed",
      refused: "the system refused isolation when Clark tried it",
      "turned-off": "isolation is turned off on the computer running Clark",
    },
    isolationTask: ({ goal, command, cwd, why }) =>
      `A background task wants to run commands in ${cwd}, starting with: ${command}\n` +
      `This machine cannot keep a command inside its project folder (${why}), so this task's commands could reach everything you can. ` +
      `Approving allows this whole task.\nThe task: ${goal}`,
    isolationTaskParked:
      "This machine cannot keep a command inside its project folder, so the task stopped to wait for your permission to run commands. Answer in the inbox and it goes on by itself.",
    isolationAlreadyAsked:
      "This command was not run. A card in this conversation already asks the user whether commands may run although this machine cannot isolate them, " +
      "and they have not answered. Do not call more commands in this turn. Once they approve that card the conversation goes on by itself, and you propose this command again.",
    isolationRemembered:
      "From now on Clark runs commands on this machine without asking about isolation again. You can change this in Settings → Control.",
    permissionRemembered: (scope) =>
      (scope === "session" ? "Remembered for this conversation, for up to 12 hours." : "Remembered.") +
      " You can revoke it with /policy or in Settings → Control.",
    publicationDecided: "You approved the publication",
    isolationFailed: "this machine could not keep the command inside its project folder as intended, so nothing was run",
    strayHomeFile: "Note: the command wrote to its private home folder, and this file was not kept:",
    terminalScope: (project) => `Clark opened this terminal, and it sees only the project ${project}. To use the whole machine, open a terminal of your own.`,
    commandRan: (cwd) => `Ran a command in ${cwd}`,
    capabilityRan: (outcome, name) => {
      const what = name === undefined ? "the package’s action" : `“${name}”`;
      return outcome === "job" ? `Started ${what}` : outcome === "done" ? `Ran ${what}` : `Could not run ${what}`;
    },
    exitEvidence: (exitCode, took) => `The command exited with code ${exitCode ?? "unknown"} after ${took}.`,
    timedOutEvidence: (took) => `The command was stopped after ${took} because it ran past its time limit.`,
    foundFrom: (where, relPath) => `found from “${where}” (${relPath})`,
    commandVerdict: (command, ended, exitCode, durationMs) =>
      `\`${command}\` ${
        ended === "stopped"
          ? `was stopped on request after ${durationMs} ms`
          : ended === "timed-out"
            ? `ran out of time after ${durationMs} ms and was stopped`
            : `exited with code ${exitCode ?? "unknown"} after ${durationMs} ms`
      }.`,
    installCard: (name, version, riskTier) => `install ${name} ${version} (${riskTier})`,
    turnOnPartsCard: (name, version, parts, riskTier) => `turn on new parts of ${name} ${version}: ${parts} (${riskTier})`,
    devSessionCard: (name, version, riskTier) =>
      `run ${name} ${version} from the folder being developed, updating as its code changes within the same reach (${riskTier})`,
    devSessionWidened: (name, generation, added) =>
      `Build ${String(generation)} of ${name} reaches more than the one before it (${added}). Your settings let installs run without asking, so it is running now; the change is recorded.`,
    devSessionRootNotOwned: (root, workspace) =>
      `Clark develops widgets on its own only in its widget workspace (${workspace}) and in folders you chose; ${root} is neither, so nothing was started. To develop that folder here, choose it yourself: press "Develop this folder" on the card, or type /develop followed by the folder's path.`,
    devBuildDenied: "you declined to run this build, so the previous one keeps running",
    devBuildExpired: "nobody answered the question about this build in time, so the previous one keeps running",
    devBuildNotActive: "the install was recorded, but this build is not the one running",
    grantCard: (ref, name, version) => `grant ${ref} to ${name} ${version}`,
    noOutput: "No output.",
    truncated: "\n… (truncated)",
    refusedWhileStopping: "Clark is shutting down, so the command was not run; nothing was done",
    didNotStart: (cause) => `the command could not be started: ${cause}`,
    mapTiles: {
      off: "Turn map tiles off: the map uses only its offline base",
      on: (origin, attribution, maxZoom, key) => `Turn on map tiles from ${origin} (${attribution}, max zoom ${String(maxZoom)}; ${key})`,
      noKey: "sends no key",
      keyParameter: (name) => `the ${name} parameter`,
      keyHeader: (name) => `the ${name} header`,
      keyMissing: (where) =>
        `needs a key through ${where}, but none is saved: the map uses only its offline base until the person enters a key in ${EN_MAP_KEY_PLACE}`,
      keySent: (origin, where) => `sends the saved key for ${origin} through ${where}, only to ${origin}`,
      keyWithheld: (boundTo, origin) =>
        `the saved key ${boundTo === undefined ? "is not bound to any origin" : `was entered for ${boundTo}`}, so it is NOT sent to ${origin}: ` +
        `this provider runs without a key — the map uses only its offline base — until the person enters the key again in ${EN_MAP_KEY_PLACE}`,
      turnedOff: "Turned map tiles off; the map uses only its offline base",
      turnedOn: (origin) => `Turned on map tiles from ${origin}`,
      setButKeyElsewhere: (origin, keyOrigin) =>
        `Set the tile provider to ${origin}, but the saved key is for ${keyOrigin ?? "another origin"}, so it is not sent there: ` +
        `the map uses only its offline base until the person enters the key again in ${EN_MAP_KEY_PLACE}`,
      setButNoKey: (origin) =>
        `Set the tile provider to ${origin}, but there is no usable key, so the map still uses only its offline base until ` +
        `the person enters a key in ${EN_MAP_KEY_PLACE}`,
    },
    packageInstructions: {
      enable: (name, version, project) =>
        `Turn on ${name} ${version}'s instructions for the project ${project}: its rules are stated when the work touches this project, after the project's own instructions, and grant nothing`,
      disable: (name, project) => `Turn off ${name}'s instructions for the project ${project}`,
      enabled: (name, project) => `Turned on ${name}'s instructions for the project ${project}; they apply from the next turn`,
      disabled: (name, project) => `Turned off ${name}'s instructions for the project ${project}; they are not stated from the next turn`,
    },
  },
  pinWords: {
    pinned: "Pinned. To undo it, press \"Unpin\" on the pinned view.",
    already: "That one is already pinned, so nothing changed.",
    full: "This conversation already holds as many pins as it can, so nothing was pinned. Unpin one and try again.",
  },
  suggestions: {
    recency: { unknown: "recently", today: "today", yesterday: "yesterday", thisWeek: "this week", earlier: "earlier" },
    continuePrefix: "Continue: ",
    unfinishedSource: (recency) => `unfinished work, ${recency}`,
    pinnedLabel: "Reopen the pinned widget",
    pinnedText: "Reopen the widget I pinned in the last conversation",
    pinnedSource: (recency) => `you pinned it, ${recency}`,
    latestLabel: "Reopen the last conversation",
    latestText: "Show me the last conversation again",
    latestSource: "carry on where you left off",
    memoryLabel: (text) => `Recall: ${text}`,
    memoryText: (text) => `Show me what was remembered: ${text}`,
    memorySource: (recency) => `saved to memory, ${recency}`,
    projectLabel: (name) => `Open the project ${name}`,
    projectText: (name) => `Open the project ${name}`,
    projectSource: "a folder used recently",
  },
  confirmations: {
    failed: {
      CONFIRMATION_NOT_FOUND: "No confirmation is waiting.",
      CONFIRMATION_EXPIRED: "The confirmation has expired. Please say the command again.",
      CONFIRMATION_ALREADY_USED: "This confirmation has already been used.",
    },
    declined: "I skipped that command.",
  },
  startup: {
    dataIsNewer: ({ dataDir, found, supported }) =>
      `The data in ${dataDir} was written by a newer version of Clark (database version ${String(found)}; this version reads up to ${String(supported)}). ` +
      "Clark did not start and changed nothing. Update Clark, or restore a backup made with this version.",
    restoreFinished: ({ dataDir, before }) =>
      `The last restore into ${dataDir} was cut off part way; Clark has now finished it.` +
      (before === undefined ? "" : ` The data from before the restore is kept in ${before}.`),
    restoreUnfinished: ({ dataDir, busy, detail, missing, list }) => {
      if (busy) return `A backup is being put back into ${dataDir}, so Clark did not start. Wait for it to finish, then start Clark again.`;
      const why = missing !== undefined ? `: ${missing} is not there` : detail === "" ? "" : `: ${detail}`;
      return (
        `Putting a backup back into ${dataDir} was cut off, and Clark could not finish it${why}. ` +
        "Clark did not start, so that it does not begin again with no data. Nothing was deleted: fix what is named above and start Clark again, " +
        `or put a backup back again; this lists them and how:\n  ${list}`
      );
    },
    waitingBeforeRetry: (minutes) => `Clark waits ${String(minutes)} minutes before it stops, so that it does not copy the data over and over. Once you have fixed this you can restart Clark at once.`,
    copying: (dataDir) =>
      `After this update the version of Clark before it can no longer open the data, so Clark is backing up ${dataDir} first. With a lot of data this takes some minutes; let it run.`,
    copied: ({ folder, back }) =>
      `The backup is in ${folder}. To go back to the version before: stop Clark, run this command, then start that version.\n  ${back}`,
    notCopied: (problem) => {
      const start = "Clark did not start and changed nothing. After this update the version of Clark before it can no longer open the data, so it has to be backed up first, ";
      const without = ` To update without a backup, start Clark once with ${UPDATE_WITHOUT_BACKUP}; there is no way back then.`;
      switch (problem.why) {
        case "no-space":
          return `${start}and there is not enough room: ${problem.folder} needs ${sizeWords(problem.needs, "en")} and has ${sizeWords(problem.free, "en")} free. Make room, then start Clark again.${without}`;
        case "in-use":
          return `${start}and another Clark is still using ${problem.dataDir}. Stop it, then start Clark again.`;
        default:
          return `${start}and the backup could not be made${problem.why === "cannot-copy" ? `: ${problem.detail}` : ""}.${without}`;
      }
    },
  },
  delivery: {
    message: (status, summary) => {
      const said = {
        succeeded: "finished",
        failed: "failed",
        uncertain: "ended without a known result",
        "needs-input": "is waiting for you",
        reminded: "is due",
      }[status];
      return `Clark: ${summary === "" ? "an automation" : `“${summary}”`} ${said}. Open ClarkCant to see it.`;
    },
    approval: (provider, summary) => `Send a status line for “${summary}” to ${provider}? The exact words are below.`,
    released: (outcome, provider) =>
      ({
        sent: `Sent to ${provider}.`,
        "not-sent": `Approved, but ${provider} did not receive it.`,
        unknown: `Handed to ${provider} with no confirmation; Clark will not send it again.`,
        "no-longer-due": "Not sent: the request or channel changed, or your settings no longer allow it.",
        refused: "Refused: nothing was sent.",
      })[outcome],
    problemTitle: "A channel was not told",
    problem: (provider, summary, problem, count) => {
      const about = `The ${provider} message about “${summary}”`;
      switch (problem) {
        case "not-sent":
          return `${about} was not sent, even after trying again. The result stays here; check the ${provider} connection.`;
        case "policy":
          return `${about} was not sent because of your settings. The result stays here; change it in Settings → Control to send it.`;
        case "unknown":
          return `${about} was handed over with no confirmation, so whether it arrived is unknown. Clark does not send it again; the inbox asks you.`;
        case "rate":
          return `“${summary}” ran so often that Clark is holding its ${provider} messages: at most 10 an hour. Those over the limit are dropped; the results stay here.`;
        case "stale":
          return `${String(count)} result(s) of “${summary}” were not sent to ${provider} because they ended more than 24 hours ago. They stay here.`;
        case "unknown-unrecorded":
          return `${about} was handed over with no confirmation, and Clark could not record that. Clark does not send it again; please check ${provider}.`;
      }
    },
  },
  channels: {
    replyNotSent: (provider, cause) => {
      const kept = "The reply stays here.";
      switch (cause.kind) {
        case "connection-gone":
          return `This reply was not sent to ${provider}: Clark is no longer connected to ${provider}. ${kept} Connect ${provider} again if Clark should answer there.`;
        case "revoked":
          return `This reply was not sent to ${provider}: the ${provider} connection was revoked. ${kept} Reconnect it for Clark to answer there.`;
        case "no-adapter":
          return `This reply was not sent to ${provider}: Clark has no ${provider} connector installed. ${kept} Install it again and Clark can answer there.`;
        case "policy":
          return `This reply was not sent to ${provider} because of your settings. ${kept} Change it in Settings → Control if Clark should answer there.`;
        case "provider":
          return `${provider} refused this reply. ${kept} Clark does not send it again on its own; check the ${provider} connection.`;
        case "ledger":
          return `This reply was not sent to ${provider}: Clark could not record it, and it sends nothing it cannot record. ${kept}`;
      }
    },
    replyUnknown: (provider, recorded) =>
      recorded
        ? `This reply was handed to ${provider} with no confirmation, so whether it arrived is unknown. Clark does not send it again; the inbox asks you whether it arrived.`
        : `This reply was handed to ${provider} with no confirmation, so whether it arrived is unknown, and Clark could not record that either. Clark does not send it again; please check ${provider} yourself.`,
    interrupted: (provider, partlySent) =>
      partlySent
        ? `Clark stopped while answering a message from ${provider}: part of the reply had reached it, the rest had not. The message is kept here; Clark does not answer it twice.`
        : `A message from ${provider} arrived just before Clark stopped and was not answered. It is kept here; Clark does not answer it twice.`,
    dropped: (provider, count) =>
      `${String(count)} older messages from ${provider} were skipped because they arrived too quickly; Clark answered the newest.`,
    toolCard: (provider, label, tool) => `Someone who is not you on ${provider} asked Clark to use “${label}” (${tool}). If you approve, the answer is sent back to that chat.`,
    toolRefused: "Refused: what the sender on the channel asked for was not done. Nothing ran.",
    toolApprovedNotRun: (why) =>
      `Approved, but it could not go ahead because ${why === "call-changed" ? "the request changed after it was shown" : why === "stopped" ? "everything is stopped" : "the chat it was asked from is no longer connected"}. Nothing ran.`,
    toolApprovedLine: "The owner approved what the sender asked for.",
    buttonRefused:
      "Someone who is not you had this button made from a channel, so it cannot run directly. Nothing ran. Ask Clark yourself if you want it done.",
  },
};

/** The host's words in one language; Vietnamese when none is named. */
export function hostText(locale: AppIntentLocale = "vi"): HostText {
  return locale === "en" ? EN : VI;
}

/**
 * The prefix a "continue this" suggestion is written with, in every language, so a goal sent from a chip in one
 * language is read back without it after the person switched to the other.
 */
export const CONTINUE_PREFIXES: readonly string[] = [VI.suggestions.continuePrefix, EN.suggestions.continuePrefix];

/** The node owner's interface language, read now: `experience.language`, Vietnamese when it was never chosen. */
export function ownerLocale(runtime: { db: Database; identity: { ownerPrincipalId: string } }): AppIntentLocale {
  return preferredAppIntentLocale({ db: runtime.db, now: nowInstant }, runtime.identity.ownerPrincipalId);
}

/**
 * The host's words in the node owner's interface language, read now.
 *
 * For the reports that are not part of anyone's turn — background work, a stopped task, an automation, a restart — the
 * person reading them is the node's owner, and their `experience.language` is read when the line is written, so a
 * report that lands after they switched language reads in the new one.
 */
export function ownerHostText(runtime: { db: Database; identity: { ownerPrincipalId: string } }): HostText {
  return hostText(ownerLocale(runtime));
}
