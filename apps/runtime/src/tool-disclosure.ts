import type { AttachmentRef } from "@clarkcant/contracts";

import { type DecideDeps, decideToolFamily } from "./jev-decider.ts";
import { projectContinuation } from "./project-name.ts";
import { readCaptureWords } from "./website-capture-words.ts";

/**
 * Progressive tool disclosure: which of the conversation's tools a turn is offered.
 *
 * Off by default. Every tool's schema is part of the system prompt, so fewer tools is fewer tokens per turn — but a
 * changed tool set is a changed prompt prefix, and the provider's prompt cache is keyed on that prefix. A per-turn
 * tool set that narrows and widens freely pays a cache write on almost every turn, which can cost more than the
 * schemas it saved. So within one session the set only grows: it starts with what the first message needs and adds a
 * family when a later message needs it. A fresh session starts narrow again. `context-economics.spec.ts` measures
 * this against offering everything.
 *
 * Narrowing never touches authority. The adapter only activates tools the session was created with, so nothing here
 * can offer a tool the conversation did not already have.
 */

export type ToolDisclosureMode = "all" | "progressive";

/** `progressive` only when asked for by exactly that name; a typo must not change what the model is offered. */
export function toolDisclosureFromEnv(env: NodeJS.ProcessEnv = process.env): ToolDisclosureMode {
  return env.CLARKCANT_TOOL_DISCLOSURE?.trim().toLowerCase() === "progressive" ? "progressive" : "all";
}

/**
 * Tools every turn keeps: asking the person, remembering, reading history and attachments, and showing a view.
 *
 * These are how a turn recovers from having been offered too little — it can ask, or look back — and showing a view, or
 * changing the one already shown, is how Clark answers at all, so none of them is ever narrowed away. A request to change
 * a view is said in the words of its own rows, which no list of hints could hold.
 */
export const CORE_TOOLS: readonly string[] = [
  "ask_user",
  "request_secret",
  "remember",
  "search_history",
  "read_attachment",
  "show_view",
  "edit_view",
];

export interface ToolFamily {
  tools: readonly string[];
  /**
   * Words (lower case) that suggest a message needs this family, matched as whole words.
   *
   * Written without diacritics, a hint matches whatever diacritics the message used. Written with them, it matches only
   * those: folded, "tối" (dark) is "tôi" (I) and "dừng" (stop) is "dùng" (use), which would switch a family on for
   * almost every Vietnamese message.
   */
  hints: readonly string[];
  /** One line for the selector, when it is asked. */
  about: string;
}

/**
 * The families a conversation's tools fall into.
 *
 * Inclusion is cheap and exclusion is a wrong answer, so the hints are generous: a short Vietnamese syllable that is
 * sometimes about something else still switches its family on. Every built-in belongs here or in CORE_TOOLS.
 * Unknown tools from other registrations stay available for compatibility.
 */
export const TOOL_FAMILIES: Readonly<Record<string, ToolFamily>> = {
  projects: {
    tools: ["find_project", "search_files", "draft_readme_images"],
    hints: ["project", "du an", "repo", "repository", "readme", "read me", "file", "files", "tep", "thu muc", "folder", "directory", "code", "ma nguon", "source"],
    about: "finding a project, files or folders on this machine",
  },
  terminal: {
    tools: ["run_command", "terminal_open", "terminal_run", "terminal_read"],
    hints: [
      "run", "chay", "lenh", "command", "terminal", "shell", "git", "npm", "pnpm", "build", "test", "install", "cai dat",
      "script", "deploy", "log", "logs",
    ],
    about: "running commands and terminals",
  },
  work: {
    tools: ["list_work", "stop_work", "read_job", "start_browser_task", "use_coding_agent", "read_agent_runs", "run_on_machine", "where_is_work", "capture_project_homepage", "find_runtime"],
    hints: [
      "task", "tasks", "job", "jobs", "tien do", "progress", "viec", "cong viec", "background", "chay nen", "stop", "dừng", "huy", "cancel", "browser",
      "trinh duyet", "website", "web", "site", "homepage", "home page", "trang", "runtime", "worker", "dang chay", "running",
      "claude", "codex", "antigravity", "anti gravity", "agy", "coding agent","agent lap trinh", "may nao", "tren may", "may kia", "may khac", "sang may", "gpu",
      "machine", "computer", "laptop", "which machine", "node",
    ],
    about:
      "background work: listing, stopping or starting tasks and browser tasks, handing work to Claude Code, Codex or Antigravity (agy), and running" +
      "work on another of the person's machines or saying which one runs it",
  },
  interface: {
    tools: ["control_app", "inspect_ui", "set_map_tiles"],
    hints: [
      "giao dien", "cai dat", "settings", "setting", "theme", "mở", "open", "man hinh", "screen", "ui", "nut", "button",
      "ban do", "map", "tile", "tiles", "widget", "widgets", "che do", "dark", "light", "tối", "sáng",
      "canvas", "quay lai", "tro lai", "xem lai", "go back", "back to",
      "ảnh", "photo", "picture", "brightness", "contrast", "tuong phan", "bao hoa", "crop", "cắt",
    ],
    about: "operating the app itself: settings, theme, screens, widgets on screen, map tiles, and simple edits of an open or attached photo",
  },
  widgets: {
    tools: ["develop_widget", "place_widget", "perform_widget_action"],
    hints: [
      "widget", "widgets", "spreadsheet", "spreadsheets", "selected cells", "text editor", "image generator",
      "audio editor", "audio renderer", "bang tinh", "o da chon", "trinh soan thao", "trinh tao anh", "trinh dung am thanh",
    ],
    about: "developing a widget from a folder, placing an installed widget or using its actions",
  },
  packages: {
    tools: ["search_directory", "manage_package", "invoke_capability", "find_capabilities", "request_capability"],
    hints: [
      "package", "packages", "gói", "tim goi", "extension", "extensions", "marketplace", "marketplaces", "capability",
      "capabilities", "plugin", "plugins", "skill", "skills", "tien ich", "phan mo rong", "kho widget", "chợ widget",
      "go cai", "uninstall", "update", "cap nhat", "what can help", "cong cu nao", "kha nang",
    ],
    about: "finding what could help with a need, searching the marketplace for packages, managing installed packages or running their capabilities",
  },
  feedback: {
    tools: ["report_feedback"],
    hints: [
      "bug report", "report a bug", "report this bug", "report a problem", "report an issue", "feature request",
      "request a feature", "send feedback", "submit feedback", "feedback for clark", "feedback for clarkcant",
      "i wish clark", "i wish clarkcant",
      "bao loi", "bao cao loi", "bao su co", "de xuat tinh nang", "gui phan hoi", "gui gop y", "gop y cho clark", "gop y cho clarkcant",
    ],
    about: "preparing a bug report or feature request about ClarkCant",
  },
  changelog: {
    tools: ["show_changelog"],
    hints: [
      "changelog", "release notes", "what s new in clark", "what s new in clarkcant", "what is new in clark",
      "what is new in clarkcant", "clark version", "clarkcant version", "version of clark", "version of clarkcant",
      "ghi chu phat hanh", "nhat ky thay doi", "clark co gi moi", "clarkcant co gi moi", "phien ban clark",
      "phien ban clarkcant", "phien ban moi", "ban cap nhat", "current version", "latest version", "latest update",
      "what changed since", "what has changed since", "phien ban nao", "thay doi tu phien ban",
    ],
    about: "what changed in ClarkCant, its installed version and release notes",
  },
  automation: {
    tools: ["create_automation", "list_automations", "update_automation", "allow_peer_tasks", "list_peers"],
    hints: [
      "automation", "tu dong", "lich", "schedule", "hang ngay", "moi ngay", "hang tuan", "daily", "weekly", "every",
      "nhắc", "remind", "peer", "may khac", "thiet bi khac", "cron",
      "phut nua", "gio nua", "phut sau", "minutes from now", "minute from now", "hours from now", "hour from now",
    ],
    about: "scheduled automations and other machines allowed to send tasks",
  },
  memory: {
    tools: ["read_memory", "forget_memory"],
    hints: ["memory", "memories", "remember", "remembered", "forget", "note", "notes", "nhớ", "quên", "ghi nho", "ghi chu"],
    about: "looking up what is remembered about the person, or forgetting a note",
  },
  inbox: {
    tools: ["read_inbox", "act_on_notice"],
    hints: ["inbox", "thong bao", "notice", "notification", "hop thu", "approval", "duyet", "phe duyet", "cho duyet"],
    about: "the inbox: notices waiting for the person and acting on them",
  },
};

const FAMILY_OF = new Map<string, string>(
  Object.entries(TOOL_FAMILIES).flatMap(([family, entry]) => entry.tools.map((tool) => [tool, family] as const)),
);

/** The family a tool belongs to, or undefined for a tool that is always offered. */
export function familyOf(tool: string): string | undefined {
  return CORE_TOOLS.includes(tool) ? undefined : FAMILY_OF.get(tool);
}

/** Lower case, NFC, every run of non-letters one space, padded so a hint can be matched as a whole word. */
function words(text: string): string {
  return ` ${text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
}

/** `words`, with diacritics folded away. */
function fold(text: string): string {
  return words(text.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "d"));
}

/** A hint written without diacritics: hints are printable text, so printable ASCII is the whole test. */
const ASCII = /^[\x20-\x7e]*$/;

/** The families a message's own words point at, by whole-word match, diacritics-aware (see `ToolFamily.hints`). */
export function hintedFamilies(text: string): Set<string> {
  // These phrases use filesystem words for other operations. Preserve separate requests for local files.
  const folded = fold(text)
    .replace(/(?<! local) (package|marketplace) directory(?= )/gu, " $1")
    .replace(/ file (a bug|an issue|a feature request)(?= )/gu, " report $1");
  const exact = words(text);
  const families = new Set<string>();
  for (const [family, entry] of Object.entries(TOOL_FAMILIES)) {
    const hit = entry.hints.some((hint) =>
      ASCII.test(hint) ? folded.includes(` ${hint} `) : exact.includes(` ${hint.normalize("NFC")} `),
    );
    if (hit) families.add(family);
  }
  if (/\b(?:in|after) (?:a|an|\d+|[a-z]+(?: [a-z]+)?) (?:minutes?|hours?)\b/u.test(folded)) families.add("automation");
  return families;
}

const projectEdit = / (?:fix|edit|change|update|replace|write|modify|patch|sua|chinh sua|cap nhat|thay|ghi) /u;

// Keep an identifier such as Tools-for-Teams together for routing only. The index
// still checks the original spelling, including every separator, against approved roots.
function foldProjectWords(text: string): string {
  return fold(text.normalize().replace(/(?<=[\p{L}\p{N}])[._-]+(?=[\p{L}\p{N}])/gu, ""));
}

/** Detect a possible target before checking the index. An unknown name needs the same boundary. */
function postfixEditTarget(text: string): boolean {
  const line = foldProjectWords(text);
  const suffix = / (?:project|repo|repository) /u.exec(line);
  if (!suffix || !projectEdit.test(line.slice(0, suffix.index + 1))) return false;
  const after = line.slice(suffix.index + suffix[0].length).trim();
  if (after && !projectContinuation(after) && !/^(?:and|or|then|va|hoac|roi|after|today|tomorrow)(?: |$)/u.test(after)) return false;
  // Work *in* a checkout names its location. An attachment or notes *for* a
  // project are still the object of the edit, even if the project is indexed.
  const before = line.slice(0, suffix.index).trim()
    .replace(/^(?:(?:hey )?clark )?(?:(?:please|could you|can you|hay|giup minh|giup toi|giup tui) )?/u, "")
    .split(" ");
  const boundary = before.findLastIndex((word) => /^(?:in|inside|under|trong|tai|for|of|from|on|cua|cho)$/u.test(word));
  if (boundary >= 0) {
    if (!/^(?:in|inside|under|trong|tai)$/u.test(before[boundary]!)) return false;
  } else if (!/^(?:fix|edit|change|update|replace|modify|patch|sua)$/u.test(before[0]!)) return false;
  const name = before.slice(boundary < 0 ? 1 : boundary + 1);
  if (name[0] === "the" || name[0] === "my") name.shift();
  return name.length > 0 && !/^(?:a|this|that)$/u.test(name[0]!);
}

const searchQualification = / (?:no|not|never|except|without|dont|don t|khong|dung|tru|but|nhung|then|roi|and|va) /u;

// Only the words between the Vietnamese search verb and the project marker
// are optional. Keep the actual project name and any scope qualifiers intact.
function lookupPhrasing(line: string): string {
  return line.replace(/ tim(?: kiem)?(?: lai)?(?: (?:giup|ho|cho)(?: (?:minh|toi|tui|anh|chi|em|to|con|ban|chung toi))?)?(?= (?:the |my |local |git |mot |cai )*(?:du an|kho git|project|repository|repo) )/u, " tim");
}

/** A drive scope must belong directly to an affirmative search, never to an alternative or exclusion. */
function separateSearch(line: string): boolean {
  const request = line.trim().replace(/^(?:(?:hey )?clark (?:oi )?)?(?:please |could you |can you |hay |giup minh |giup toi |giup tui )?/u, "");
  if (searchQualification.test(line)) return false;
  const object = request.replace(/^(?:search for|look for|find|locate|tim kiem|tim) /u, "");
  if (object === request) return false;
  if (/^(?:the |my )?(?:emails?|messages?|updates?|news|notes?|mail|thu|tin nhan|tin tuc) (?:about|regarding|concerning|on|ve) /u.test(object)) return true;
  const target = object.replace(/ (?:(?:on|across|in) (?:all drives|every drive|all disks|every disk)|(?:tren|trong) (?:tat ca (?:cac )?|moi )o dia)$/u, "");
  if (object === target) return false;
  // For a longer or ambiguous phrase, keep the approved-folder boundary and allow a separate general search.
  return /^(?:(?:the|my) )?(?:[\p{L}\p{N}]+ (?:project|repo|repository)|(?:project|repo|repository|du an|kho git) [\p{L}\p{N}]+)$/u.test(target);
}

function lookupBeforeMarker(text: string, line: string): boolean {
  const namedLookup = / (?:find|locate|look for|search for) (?:(?!(?:in|of|from|inside|within|under|for) )[\p{L}\p{N}]+ ){1,5}(?:project|repository|repo) /u;
  if (namedLookup.test(line)) return true;
  // Joining a punctuated name must not turn project documentation into a checkout
  // or discard a separate request to search every drive.
  const joined = foldProjectWords(text);
  const name = namedLookup.exec(joined);
  if (!name || separateSearch(joined)) return false;
  const after = joined.slice(name.index + name[0].length).trim();
  return projectContinuation(after) || /^(?:or|hoac) /u.test(after) || searchQualification.exec(` ${after} `)?.index === 0;
}

/** Route explicit local lookups and named project timers before a provider chooses tools. */
export function localProjectRequest(text: string): "lookup" | "timer" | undefined {
  const line = fold(text);
  if (!/ (?:du an|kho git|project|repository|repo) /u.test(line)) return;
  // A reminder to the person is not a request to schedule a project edit.
  if (/ (?:remind me|set a reminder|nhac (?:minh|toi|tui|nho)) /u.test(line)) return;
  const delayed = / (?:phut nua|gio nua|hen gio|len lich|sau [a-z0-9]+ (?:phut|gio)|schedule|(?:in|after) [a-z0-9]+(?: [a-z]+)? (?:minutes?|hours?)) /u.test(line);
  const edit = projectEdit.test(line);
  const recurring = / (?:every [a-z0-9]+ (?:minutes?|hours?)|every (?:minute|hour)|moi (?:[a-z0-9]+ )?(?:phut|gio)) /u.test(line);
  const atTime = / (?:at|luc|vao) \d+(?: \d+)?(?: am| pm)? /u.test(line);
  const local = / (?:local|locally|on (?:this|my) (?:computer|machine|pc)|tren may|cuc bo) /u.test(line);
  if (!local && / (?:github|gitlab|bitbucket|on the web|tren mang) /u.test(line)) return;
  const namedEdit = edit && postfixEditTarget(text);
  const targeted = local || namedEdit || / (?:git (?:project|repo|repository)|kho git|(?:in|inside|of|under|trong|cua|tai) (?:the |my )?(?:project|repository|repo|du an)|(?:fix|edit|update|sua|cap nhat) (?:project|repository|repo|du an)) /u.test(line);
  if ((delayed || recurring || atTime) && edit && (targeted || / [\p{L}\p{N}]+ (?:project|repo|repository) $/u.test(line))) return "timer";
  const lookupWords = lookupPhrasing(line);
  if (!edit && separateSearch(lookupWords)) return;
  const lookup = / (?:find|locate|look for|search for|tim|tim kiem) (?:the |my |local |git |mot |cai )*(?:du an|kho git|project|repository|repo) /u.test(lookupWords);
  const namedFirst = lookupBeforeMarker(text, line);
  const location = / (?:where (?:is|are|can i find)|location of|o dau|nam o dau|duong dan) /u.test(line);
  // Only a plain edit of a generic object in an unnamed checkout can wait for a coding worker.
  // Extra words can identify a project, another action or a time the timer parser does not support.
  if (edit && targeted && /^[\p{L}\p{M} ]+[.!?]?$/u.test(text.trim())) {
    const request = line.replace(/^ (?:please|can you|could you|hay|giup minh|giup toi|giup tui) /u, " ");
    const verb = projectEdit.exec(request);
    if (verb?.index === 0) {
      const object = request.slice(verb[0].length);
      if (/^(?:(?:the|a|an) )?(?:bugs?|errors?|issues?|tests?|code|loi|bai kiem tra|ma nguon) (?:in|inside|trong|tai) (?:the )?(?:project|repo|repository|du an) $/u.test(object)) return;
    }
  }
  if (lookup || namedFirst || location || edit && targeted || local && / (?:find|locate|search|look for|check|tim|them|kiem tra) /u.test(line)) return "lookup";
  return undefined;
}

/** A restriction for this message only. The host tools still check the person's exact request. */
export type ImageToolScope = "website" | "readme" | "attachments" | "local-search";

export function imageToolScope(
  text: string,
  channel: "voice" | "chat",
  refs: readonly AttachmentRef[],
): ImageToolScope | undefined {
  // Scope even a malformed or ambiguous capture before the model's first call. Keep a request to
  // add already selected screenshots to a README on the existing attachment path.
  const folded = fold(text);
  const hasImages = refs.some((ref) => ref.kind === "image");
  const readme = hasImages && /\bread\s?mes?\b/iu.test(text);
  if (readme && /^ (?:hey )?(?:clark )?(?:please |hay |lam on |giup minh |giup toi |giup tui )?(?:add|append|include|insert|put|embed|place|them|chen|dua|gan|bo sung) /u.test(folded)) return "readme";
  // Keep explicit addresses with the existing named-site browser. A reference to a screenshot
  // in a question or a file search is not an instruction to capture one.
  const command = /^ (?:hey )?(?:clark )?(?:please |hay |lam on |giup minh |giup toi |giup tui )?(?:(?:take|capture) (?:a |one |a few |some |several )?screen ?shots?|screen ?shots?|capture|chup) /u;
  if (command.test(folded) && / (?:website|web|webpage|site|home ?page|trang chu|trang web|dashboard) /u.test(folded)) {
    const address = /(?:^|\s)(?:https?:\/\/)?(?:[\w-]+\.)+[a-z]{2,}(?:[/:?#]\S*)?[.,!]?(?=\s|$)/iu;
    const subject = fold(text.replace(address, " ")).replace(command, "");
    const urlOnly = /^(?:(?:of|the|public|anh|man hinh|cua|trang chu|trang web|cong khai|website|webpage|home ?page|site|at|tai) )*(?:now )?(?:(?:please|nhe|nha|giup minh|giup toi|giup tui) )?$/u;
    if (!address.test(text) || !urlOnly.test(subject)) return "website";
  }
  // The same request in another order or with other words: “add a hero shot of Atlas to the README”.
  if (!hasImages && readCaptureWords(text.normalize().toLowerCase().trim().replace(/\s+/gu, " "), undefined)) return "website";
  if (!hasImages) return;
  if (readme) return "readme";
  // Speech recognition can drop the destination entirely. Earlier turns, filenames and other prompt
  // context cannot supply a request to search this machine or run a command.
  if (channel !== "voice" || !refs.some((ref) => ref.mime === "image/png")) return;
  const direct = folded.trim().replace(/^(?:clark )?(?:please |hay |lam on )?/, "");
  if (/^(?:run |execute |chay |thuc thi |(?:open|mo) (?:the )?terminal(?: |$))/.test(direct)) return;
  // Looking for a place to put a picture is not a request for a terminal or a filesystem search.
  if (/^(?:search|find|locate|tim|tim kiem) (?:for )?(?:the |my )?(?:files?|folders?|directories|directory|projects?|repos?|repository|tep|thu muc|du an)(?: |$)/.test(direct)) {
    return "local-search";
  }
  return "attachments";
}

/** Enforce the same boundary at execution even when the adapter cannot hide a tool. */
export function withheldForImages(scope: ImageToolScope, tool: string): boolean {
  if (scope === "website") return tool !== "capture_project_homepage" && tool !== "stop_work";
  if (tool === "capture_project_homepage") return true;
  return familyOf(tool) === "terminal" ||
    (scope !== "local-search" && (tool === "find_project" || tool === "search_files")) ||
    (scope !== "readme" && tool === "draft_readme_images");
}

export interface ToolDisclosurePlan {
  /** The names to activate, or undefined to leave the session's tools as they are. */
  active: readonly string[] | undefined;
  families: readonly string[];
  reason: "all" | "hinted" | "selector" | "no-hint" | "unchanged";
}

/**
 * The tools for one turn.
 *
 * `current` is what the session offers now, undefined for everything (a session starts with everything, and a
 * progressive plan narrows it on its first turn). Families used on the last turn stay on, which is also what the
 * grow-only rule implies. When the message hints at nothing, the selector may name one family if an operator opted in;
 * otherwise, and whenever the selector does not decide, the turn is offered everything — a wrong guess there would
 * cost a turn, which is worse than the tokens.
 */
export async function planToolDisclosure(input: {
  mode: ToolDisclosureMode;
  registered: readonly string[];
  current: readonly string[] | undefined;
  text: string;
  usedLastTurn: readonly string[];
  focusedWidget?: boolean;
  /** The message may be about a paired machine, whose name no list of hints can hold. */
  aboutMachine?: boolean;
  decider?: DecideDeps;
}): Promise<ToolDisclosurePlan> {
  if (input.mode === "all") return { active: undefined, families: [], reason: "all" };

  const families = hintedFamilies(input.text);
  if (input.focusedWidget) families.add("widgets");
  // What a machine may do here is said about it by name, and in as many ways as people have.
  if (input.aboutMachine === true) families.add("automation");
  for (const tool of input.usedLastTurn) {
    const family = familyOf(tool);
    if (family !== undefined) families.add(family);
  }
  for (const tool of input.current ?? []) {
    const family = familyOf(tool);
    if (family !== undefined) families.add(family);
  }

  let reason: ToolDisclosurePlan["reason"] = "hinted";
  const present = new Set(input.registered.map(familyOf).filter((family): family is string => family !== undefined));
  if (![...families].some((family) => present.has(family)) && input.current === undefined) {
    // Nothing points anywhere and nothing is narrowed yet: the selector may name a family, else everything stays.
    const offered = Object.fromEntries([...present].map((family) => [family, TOOL_FAMILIES[family]?.about ?? family]));
    const decided =
      input.decider === undefined || present.size < 2
        ? undefined
        : await decideToolFamily(input.decider, { text: input.text, families: offered }).catch(() => undefined);
    if (decided?.status !== "chosen") return { active: [...input.registered], families: [...present], reason: "no-hint" };
    families.add(decided.family);
    reason = "selector";
  }

  const active = input.registered.filter((tool) => {
    const family = familyOf(tool);
    return family === undefined || families.has(family);
  });
  const unchanged =
    input.current !== undefined && active.length === input.current.length && active.every((tool) => input.current?.includes(tool));
  return {
    active: unchanged ? undefined : active,
    families: [...families].filter((family) => present.has(family)).sort(),
    reason: unchanged ? "unchanged" : reason,
  };
}
